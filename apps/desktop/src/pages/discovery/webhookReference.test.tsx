// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscoveryReferenceProvider } from '../../../../../shared/chat/DiscoveryReferences';
import { appendDownloadedFile } from '../../../../../shared/chat/DownloadedFileContext';
import { discoveryReference } from '../../../../../shared/conversation/discoveryDocument';
import type { AttachmentReference } from '../../../../../shared/conversation/attachmentTypes';
import { fileUploadByteLimit, UploadPolicyError } from '../../../../../shared/remote-chat/policy';
import { webhookClient, type InboxEntry } from '../../../../../shared/webhooks/protocol';
import {
  webhookSnapshot, webhookSource, type Compose, type WebhookDraft,
} from '../../../../../shared/webhooks/reference';
import {
  useReceiveWebhookDraft, useWebhookComposer, WebhookDraftContext,
} from '../../../../../shared/webhooks/useWebhookDraft';

const host = 'https://inbox.example.test';
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const deviceId = uuid(1);
const selection = { deviceId, cwd: '/project', entries: [{ id: uuid(3), handled: false }] };
const message = (id: string): InboxEntry => ({
  id, deviceId, hookId: uuid(2), source: 'Dot', title: 'Review', message: 'a'.repeat(200) + ' 完整正文',
  createdAt: '2026-12-29T00:00:00Z', handled: false, cwd: '/private', threadId: 'other',
});

afterEach(() => vi.unstubAllGlobals());

describe('Webhook references', () => {
  it('preserves a full inbox in order without copying account or routing fields', async () => {
    const entries = Array.from({ length: 500 }, (_, i) => ({ id: uuid(i + 3), handled: false }));
    let active = 0, max = 0;
    const open = vi.fn(async (id: string) => {
      max = Math.max(++active, max);
      await Promise.resolve();
      active--;
      return { ...message(id), key: 'credential' };
    });
    const progress = vi.fn();
    const snapshot = await webhookSnapshot({ open }, { ...selection, entries }, new AbortController().signal, progress);
    expect(open).toHaveBeenCalledTimes(500);
    expect(progress).toHaveBeenCalledTimes(124);
    expect(max).toBe(4);
    expect(snapshot.ids).toEqual(new Set(entries.map(entry => entry.id)));
    const contents = Buffer.from(snapshot.data, 'base64').toString('utf8');
    expect(contents).not.toMatch(/credential|deviceId|hookId|threadId|private/);
    expect(JSON.parse(contents).messages).toEqual(entries.map(({ id }) => ({
      id, source: 'Dot', title: 'Review', message: message(id).message,
      createdAt: message(id).createdAt, handled: false,
    })));
  });

  it('rejects an oversized selection instead of truncating it or silently leaving items out', async () => {
    const text = '字'.repeat(20_000);
    const entries = Array.from({ length: Math.ceil(fileUploadByteLimit() / (text.length * 3)) + 10 },
      (_, i) => ({ id: uuid(i + 3), handled: false }));
    const open = vi.fn(async (id: string) => ({ ...message(id), message: text }));
    await expect(webhookSnapshot({ open }, { ...selection, entries }, new AbortController().signal))
      .rejects.toBeInstanceOf(UploadPolicyError);
    expect(open.mock.calls.length).toBeLessThan(entries.length);
  });

  it('rejects changed states, repeated IDs and canceled reads without creating a partial reference', async () => {
    const abort = new AbortController();
    const client = { open: vi.fn(async (id: string) => ({ ...message(id), handled: true })) };
    const repeated = { ...selection, entries: [...selection.entries, ...selection.entries] };
    await expect(webhookSnapshot(client, repeated, abort.signal)).rejects.toThrow('client.webhooks.invalid');
    expect(client.open).not.toHaveBeenCalled();
    await expect(webhookSnapshot(client, selection, abort.signal)).rejects.toThrow('client.webhooks.batchChanged');
    abort.abort();
    await expect(webhookSnapshot(client, selection, abort.signal)).rejects.toThrow('client.webhooks.draftFailed');
    expect(client.open).toHaveBeenCalledTimes(1);
    const final = new AbortController();
    const open = async (id: string) => { final.abort(); return message(id); };
    await expect(webhookSnapshot({ open }, selection, final.signal)).rejects.toThrow('client.webhooks.draftFailed');
  });

  it('validates all IDs before editing and stops on a mismatched or lost receipt without retries', async () => {
    const [a, b, c] = [uuid(3), uuid(4), uuid(5)];
    const send = vi.fn().mockResolvedValueOnce({ status: 200, data: { id: a } })
      .mockResolvedValueOnce({ status: 200, data: { id: c } }).mockRejectedValueOnce(new Error('offline'));
    const source = webhookSource(webhookClient(host, send), new Set([a, b, c]));
    const abort = new AbortController();
    const run = (messageIds: string[], handled = true) =>
      source.perform({ action: 'setStatus', messageIds, handled }, abort.signal);
    for (const ids of [[], [a, a], [a, uuid(9)]]) expect(await run(ids)).toEqual({ status: 'invalid' });
    expect(send).not.toHaveBeenCalled();
    expect(await run([a, b, c])).toEqual({ status: 'updated', messageIds: [a] });
    expect(await run([b], false)).toEqual({ status: 'updated', messageIds: [] });
    abort.abort();
    expect(await run([c])).toEqual({ status: 'unavailable' });
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { action: 'resolve', id: a }, { action: 'resolve', id: b }, { action: 'reopen', id: b },
    ]);
  });

  it('limits a status update to 50 distinct messages even when the reference contains more', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => uuid(i + 3));
    const edit = vi.fn(async () => undefined);
    const source = webhookSource({ edit, statuses: vi.fn() }, new Set(ids));
    const run = (messageIds: string[]) =>
      source.perform({ action: 'setStatus', messageIds, handled: false }, new AbortController().signal);
    expect(await run(ids)).toEqual({ status: 'invalid' });
    expect(edit).not.toHaveBeenCalled();
    const allowed = ids.slice(0, 50);
    expect(await run(allowed)).toEqual({ status: 'updated', messageIds: allowed });
    expect(edit.mock.calls).toEqual(allowed.map(id => ['reopen', id]));
  });

  it('keeps references out of other scopes, merges existing uploads and never replays a navigation', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(document.createElement('div'));
    const api = webhookClient(host, async request => ({ status: 200,
      data: request ? message(uuid(3)) : { computers: [], hooks: [], index: selection.entries } }));
    const open = vi.fn();
    const focus = vi.fn();
    const failed = vi.fn();
    let attachments: AttachmentReference[] = [];
    let compose!: Compose;
    let draft: WebhookDraft | undefined;
    let n = 10;
    const newId = () => uuid(++n);
    function Fixture({ cwd, threadId }: { cwd: string; threadId: string | null }) {
      compose = useWebhookComposer(api, open);
      useReceiveWebhookDraft({ active: true, cwd, threadId, focus, failed, add: file => {
        const existing = { name: file.name, path: '', data: 'e30=', kind: 'file' as const };
        attachments = appendDownloadedFile([existing], file, 'relay');
      } });
      return null;
    }
    const render = (cwd = selection.cwd, threadId: string | null = null, owner = 'one') => act(async () => {
      root.render(<StrictMode><DiscoveryReferenceProvider page="webhooks" newId={newId} owner={owner}
        openChat={vi.fn()} report={vi.fn()}>
        <WebhookDraftContext.Provider value={draft}>
          <Fixture cwd={cwd} threadId={threadId} />
        </WebhookDraftContext.Provider>
      </DiscoveryReferenceProvider></StrictMode>);
    });
    try {
      await render();
      await compose(selection);
      expect(open).toHaveBeenCalledWith(deviceId, '', expect.objectContaining({ cwd: selection.cwd }));
      draft = open.mock.calls[0][2];
      await render('/other');
      await render(selection.cwd, 'another');
      expect(focus).not.toHaveBeenCalled();
      await render();
      await render();
      expect(focus).toHaveBeenCalledTimes(1);
      expect(attachments).toHaveLength(2);
      const file = attachments[1];
      expect(file.name).toBe('(2) ' + attachments[0].name);
      expect(file.discovery?.module).toBe('webhooks');
      expect(discoveryReference(file.discovery, file.name)).toEqual(file.discovery);
      expect(discoveryReference(file.discovery, 'other.txt')).toBeUndefined();
      expect(discoveryReference({ ...file.discovery, allowSend: true }, file.name)).toBeUndefined();
      await compose({ ...selection, threadId: 'requested' });
      draft = open.mock.calls[1][2];
      await render(selection.cwd, 'requested', 'different account');
      expect(focus).toHaveBeenCalledTimes(1);
      expect(failed).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });
});
