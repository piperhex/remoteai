import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import type { PaseoClient } from '@getpaseo/client';
import type { CliHistory, ExternalEngine } from '../../../shared/cli-gui/types';
import { CliService } from './service';
import { cliImages, CliImages } from './images';
import { cliThread } from '../../../shared/cli-gui/presentation';
import { MAX_CHAT_IMAGE_CHARS } from '../../../shared/remote-chat/attachments';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    expect(relative(tmpdir(), directory)).toMatch(/^remoteai-image-test-[^\\/]+$/);
    await rm(directory, { recursive: true, force: true });
  }
});
async function fixture(engine: ExternalEngine) {
  const root = await mkdtemp(join(tmpdir(), 'remoteai-image-test-')); directories.push(root);
  const current = { id: 'agent', provider: engine, model: 'native', cwd: root, updatedAt: new Date().toISOString(),
    labels: { remoteai: 'cli-gui', remoteaiClaudeAccount: 'account' }, status: 'idle', pendingPermissions: [] };
  const subscription = Object.assign(vi.fn(), { ready: Promise.resolve() });
  let sent = false;
  let replay = false;
  const agent = { id: current.id, current: () => current, refresh: async () => ({ agent: current }),
    status: 'idle', pendingPermissions: [], send: vi.fn(async () => { sent = true; }),
    timeline: { subscribe: () => subscription,
      refetch: async () => ({ agent: current, entries: sent ? [{ seqStart: 1, seqEnd: 1,
        item: { type: 'user_message', text: '[Image]',
          ...(replay ? {} : { clientMessageId: 'image-message' }) } }] : [], hasOlder: false }) } };
  const runtime = { root, connect: async () => ({ agents: { ref: () => agent } }) as unknown as PaseoClient,
    status: async () => ({ status: 'ready' as const, version: 'test' }), install() {}, close: async () => {},
    accountBridge: async () => { throw new Error('Unexpected bridge request'); } };
  return { root, agent, replay: () => { replay = true; }, service: () => new CliService(runtime, () => {}) };
}

it.each(['claude', 'gemini'] as const)('%s sends real image blocks and restores image-only history after restart',
  async engine => {
    const setup = await fixture(engine);
    await setup.service().request({ engine, action: 'send', id: 'agent', messageId: 'image-message', text: '', images: [png] });
    const nativeText = engine === 'claude' ? '[image]' : '';
    expect(setup.agent.send).toHaveBeenCalledExactlyOnceWith(nativeText, { messageId: 'image-message',
      images: [{ mimeType: 'image/png', data: png.split(',')[1] }] });
    setup.replay();
    const history = await setup.service().request({ engine, action: 'read', id: 'agent' }) as CliHistory;
    const source = history.entries[0].images![0];
    expect(source).toMatch(/^chat-image:\/\/[a-f0-9]{64}$/);
    expect(history.entries[0].text).toBe('');
    expect(cliThread(history)?.turns?.[0].items[0].content).toContainEqual({ type: 'image', url: source });
    expect(await setup.service().request({ engine, action: 'image', id: 'agent', source })).toBe(png);
    await expect(new CliImages(setup.root).load('other-session', source)).rejects.toThrow();
    await expect(setup.service().request({ engine, action: 'image', id: 'agent', source: '../secrets.png' }))
      .rejects.toThrow('invalidRequest');
  });

it.each(['claude', 'gemini'] as const)('%s restores the sent file as an attachment chip', async engine => {
  const setup = await fixture(engine);
  const path = join(setup.root, 'notes.md');
  const attachments = [{ kind: 'file' as const, name: 'notes.md', path }];
  const service = setup.service();
  const send = { action: 'send' as const, engine, id: 'agent', messageId: 'file-1', text: '' };
  await expect(service.request({ ...send, attachments: [{ ...attachments[0], data: 'aGVsbG8=' }] }))
    .rejects.toThrow('unsupportedContent');
  expect(setup.agent.send).not.toHaveBeenCalled();
  await service.request({ ...send, attachments });
  expect(setup.agent.send).toHaveBeenCalledExactlyOnceWith('@' + JSON.stringify(path), { messageId: 'file-1' });
  setup.replay();
  const history = await setup.service().request({ engine, action: 'read', id: 'agent' }) as CliHistory;
  expect(history.entries[0]).toMatchObject({ attachments, text: '' });
  expect(cliThread(history)?.turns?.[0].items[0].content).toContainEqual({ type: 'mention', name: 'notes.md', path });
});

it('sends selected conversation context and shows only the reference in history', async () => {
  const setup = await fixture('claude');
  const attachments = [{ kind: 'conversation' as const, name: 'Plan', path: 'codex-thread://plan' }];
  const request = { action: 'send' as const, id: 'agent', engine: 'claude' as const, messageId: 'ref',
    text: 'Check the plan', attachments };
  const worker = setup.service();
  await expect(worker.request(request)).rejects.toThrow('historyFailed');
  const prepared = { ...request,
    referenceContext: '<codex_gui_conversation_context>private</codex_gui_conversation_context>' };
  await worker.request(prepared);
  expect(setup.agent.send).toHaveBeenCalledExactlyOnceWith(request.text + '\n' + prepared.referenceContext,
    { messageId: 'ref' });
  setup.replay();
  const history = await worker.request({ action: 'read', id: 'agent', engine: 'claude' }) as CliHistory;
  expect(history.entries[0]).toMatchObject({ text: request.text, attachments });
  expect(JSON.stringify(history)).not.toContain('private');
});

it('keeps a follow-up on its original provider until both the live turn and approvals finish', async () => {
  const setup = await fixture('claude');
  const target = { id: 'agent', engine: 'claude' as const };
  const worker = setup.service();
  setup.agent.status = 'running';
  try {
    await worker.request({ ...target, action: 'send', messageId: 'queued', text: 'Next', enqueue: true });
    const history = await worker.request({ ...target, action: 'read' }) as CliHistory;
    expect(history.queue).toEqual([expect.objectContaining({ id: 'queued', text: 'Next' })]);
    expect(setup.agent.send).not.toHaveBeenCalled();
    setup.agent.status = 'idle';
    await expect(worker.request({ action: 'switchThread', engine: 'claude', source: target,
      target: { engine: 'codex', id: 'new' }, revision: 0 })).rejects.toThrow('busy');
    (setup.agent.pendingPermissions as unknown[]).push({ id: 'approval' });
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(setup.agent.send).not.toHaveBeenCalled();
    setup.agent.pendingPermissions = [];
    await vi.waitFor(() => expect(setup.agent.send).toHaveBeenCalledExactlyOnceWith('Next', {
      messageId: 'queued',
    }), { timeout: 3000 });
    await vi.waitFor(async () => {
      const complete = await worker.request({ ...target, action: 'read' }) as CliHistory;
      expect(complete.queue).toBeUndefined();
    });
  } finally { await worker.close(); }
});

it('rejects invalid MIME, base64, counts and payload shapes before sending', async () => {
  for (const images of [null, 'invalid', [png.replace('image/png', 'image/svg+xml')],
    [png.replace('iVBOR', '@VBOR')], [png + 'x'], Array(9).fill(png),
    ['data:image/png;base64,' + 'A'.repeat(MAX_CHAT_IMAGE_CHARS)]]) {
    expect(() => cliImages(images)).toThrow('invalidRequest');
  }
  const setup = await fixture('claude');
  await expect(setup.service().request({ engine: 'claude', action: 'send', id: 'agent',
    messageId: 'image-message', text: '', images: [] })).rejects.toThrow('invalidRequest');
  expect(setup.agent.send).not.toHaveBeenCalled();
});
