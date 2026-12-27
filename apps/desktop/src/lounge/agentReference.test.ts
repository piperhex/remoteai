import { createHash, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { appendDownloadedFile } from '../../../../shared/chat/DownloadedFileContext';
import { mergeDraftReferences } from '../pages/codexGui/fileImageDraft';
import {
  type DiscoveryRequest, DiscoverySources, REFERENCE_HOURS,
} from '../../../../shared/conversation/discoveryDocument';
import { submittedAttachment } from '../../../../shared/conversation/attachmentTypes';
import { loungeReference, LOUNGE_CONTEXT_LIMIT } from '../../../../shared/lounge/agentReference';
import { historyPosition, type HistoryQuery } from '../../../../shared/lounge/archive';
import type { LoungeMessage, LoungeSnapshot } from '../../../../shared/lounge/types';
import { getInterfaceLanguage, setInterfaceLanguage } from '../../../../shared/localization/interfaceLanguage';
import { systemLanguage } from '../../../../shared/localization/language';
import { displayText as t } from '../../../../shared/localization/messages';
import { remoteAttachments } from '../../../../shared/remote-chat/composerAttachments';

const self = { id: 'user-id', account: 'Alice' };
const bob = { id: 'peer-id', account: 'Bob', nickname: '小林', avatar: 'private-avatar', remark: 'private-label' };
const read = { action: 'read', before: 3, after: 3 } as const;
const send = { action: 'send', text: '收到！', replyToReference: false } as const;
const time = (id: number) => new Date(1000 * id).toISOString();
const message = (index: number, direct = false): LoungeMessage => ({
  type: 'message', id: 'item-' + index, text: String(index), images: [], sender: bob, sentAt: time(index),
  ...(direct && { recipient: self, generation: 7, conversation: bob.id }),
});

async function fixture(direct = false, allowSend = false) {
  const state: LoungeSnapshot = { status: 'connected', user: self, policy: { moderator: false, mutedUntil: null },
    conversation: direct ? bob.id : '', contacts: [], blocked: [], messages: [], unread: 0, unreadByConversation: {},
    historyRevision: 1, historyError: false, directAvailable: true };
  const selected = message(5, direct);
  selected.images.push('private-image');
  selected.reply = { senderId: self.id, account: 'Alice', id: 'secret-id', text: 'hello', imageCount: 0 };
  if (direct) selected.attachments = [{ id: randomUUID(), device: 'secret-device', grant: 'secret-grant',
    kind: 'file', size: 50, mime: 'text/plain', name: '会议纪要.txt' }];
  const control = new AbortController();
  const { signal } = control;
  const host = {
    snapshot: () => state,
    retainsHistory: vi.fn((_item: LoungeMessage) => true),
    lookupMessage: vi.fn(async (): Promise<LoungeMessage | undefined> => selected),
    searchHistory: vi.fn(async (query: HistoryQuery) => ({
      messages: (query.before ? [4, 3, 2] : [8, 7, 6]).map(i => message(i, direct)),
    })),
    send: vi.fn(async () => {}),
  };
  const { bytes, lounge } = (await loungeReference(host, selected, allowSend, signal))!;
  return { host, state, signal, control, selected, lounge, bytes };
}

afterEach(() => vi.useRealTimers());

it('switches permissions, explanations and filenames offline with the existing English fallback', () => {
  const previous = getInterfaceLanguage();
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  const keys = ['agentAccess', 'agentAddReference', 'agentSend', 'agentReadName', 'agentSendName',
    'agentReferenceUnavailable'];
  const values = { count: 10, hours: 8, chat: 'chat', name: 'Bob', time: '15-00' };
  try {
    for (const key of keys) {
      const labels = new Set<string>();
      for (const language of ['zh', 'ja', 'ru', systemLanguage('fr-FR')] as const) {
        setInterfaceLanguage(language);
        const label = t('client.lounge.' + key, values);
        expect(label).not.toMatch(/client\.lounge|\{\w+\}/);
        if (key.endsWith('Name')) expect(label).toContain('Bob');
        labels.add(label);
      }
      expect(labels.size).toBe(4);
    }
    expect(network).not.toHaveBeenCalled();
  } finally {
    setInterfaceLanguage(previous);
    vi.unstubAllGlobals();
  }
});

it.each([true, false])('limits each side in the original chat after navigation (direct=%s)', async direct => {
  const { state, host, signal, lounge, selected, bytes } = await fixture(direct);
  state.conversation = 'another-chat';
  const result = await lounge.perform(read, signal);
  expect(result).toMatchObject({ status: 'context', message: { text: '5', imageCount: 1, sender: '小林',
    mine: false, reply: { sender: 'Alice', text: 'hello' }, files: direct ? ['会议纪要.txt'] : [] },
    before: [{ text: '2' }, { text: '3' }, { text: '4' }], after: [{ text: '6' }, { text: '7' }, { text: '8' }] });
  const cursor = historyPosition(selected);
  const query = { query: '', limit: 3, conversation: direct ? bob.id : '' };
  expect(host.searchHistory).toHaveBeenCalledWith({ ...query, before: cursor });
  expect(host.searchHistory).toHaveBeenCalledWith({ ...query, after: cursor });
  expect(JSON.parse(bytes)).toMatchObject({ chat: direct ? 'direct' : 'group', message: { text: '5' } });
  expect(bytes + JSON.stringify(result)).not.toMatch(/private-|secret-|user-id|peer-id|item-|avatar|grant|device/);
  expect(await lounge.perform({ ...read, before: 0, after: 0 }, signal))
    .toMatchObject({ status: 'context', before: [], after: [] });
  for (const before of [-1, LOUNGE_CONTEXT_LIMIT + 1, 0.1, NaN]) {
    expect(await lounge.perform({ ...read, before }, signal)).toEqual({ status: 'invalid' });
  }
  expect(host.searchHistory).toHaveBeenCalledTimes(2);
});

it('filters cross-chat, stale, removed and misaddressed history rows, including private replies', async () => {
  const { host, lounge, signal } = await fixture(true);
  host.retainsHistory.mockImplementation(row => row.id !== 'item-4');
  const rows = [message(4, true), message(3), { ...message(2, true), generation: 6 },
    { ...message(1, true), recipient: { ...self, id: 'other' } },
    { ...message(0, true), sender: self, recipient: bob }];
  host.searchHistory.mockResolvedValueOnce({ messages: rows });
  expect(await lounge.perform({ ...read, before: 10, after: 0 }, signal))
    .toMatchObject({ status: 'context', before: [{ mine: true, text: '0' }] });
});

it('honors the original send checkbox, including when the remote host asks to send directly', async () => {
  const { lounge, host, signal } = await fixture(true);
  expect(await lounge.perform(send, signal)).toEqual({ status: 'readOnly' });
  expect(host.send).not.toHaveBeenCalled();
});

it('replaces an earlier send grant when reselecting a read-only message in local and remote drafts', async () => {
  const sources = new DiscoverySources(randomUUID);
  const upload = async (allow: boolean) => {
    const { lounge, bytes } = await fixture(false, allow);
    return submittedAttachment({ kind: 'file', name: allow ? 'send.json' : 'read.json', path: '',
      data: Buffer.from(bytes).toString('base64'), discovery: sources.bindLounge(lounge) });
  };
  const writable = await upload(true), readOnly = await upload(false);
  const other = { ...writable, discovery: undefined, name: 'other.json' };
  const original = [other, writable];
  expect(mergeDraftReferences(original, [readOnly])).toEqual([other, readOnly]);
  expect(appendDownloadedFile(original, readOnly, 'relay')).toEqual([other, readOnly]);
  expect(appendDownloadedFile([readOnly], writable, 'direct')).toEqual([writable]);
});

it.each([false, true])('routes standalone and quoted sends to the original chat (direct=%s)', async direct => {
  const { lounge, state, host, signal } = await fixture(direct, true);
  state.conversation = 'other';
  const to = direct ? bob.id : undefined;
  const status = direct ? 'queued' : 'sent';
  expect(await lounge.perform(send, signal)).toEqual({ status });
  expect(host.send).toHaveBeenCalledWith({ to, text: send.text, reply: undefined, images: [] });
  expect(await lounge.perform({ ...send, replyToReference: true }, signal)).toEqual({ status });
  expect(host.send).toHaveBeenCalledWith({ to, text: send.text, images: [],
    reply: { id: 'item-5', senderId: bob.id, account: 'Bob', text: '5', imageCount: 1 } });
});

it('does not dispatch invalid, blocked, reset, deleted, disconnected or abandoned sends', async () => {
  const { state, host, signal, lounge, selected, control } = await fixture(true, true);
  for (const text of [' ', '\0', '🙂'.repeat(4001)]) {
    expect(await lounge.perform({ ...send, text }, signal)).toEqual({ status: 'invalid' });
  }
  const unavailable = async () => expect(await lounge.perform(send, signal)).toEqual({ status: 'unavailable' });
  state.blocked = [bob.id]; await unavailable();
  state.blocked = []; state.status = 'connecting'; await unavailable();
  state.status = 'connected'; state.directAvailable = false; await unavailable();
  state.directAvailable = true;
  host.lookupMessage.mockResolvedValueOnce(undefined); await unavailable();
  host.lookupMessage.mockResolvedValueOnce({ ...selected, generation: 8 }); await unavailable();
  host.lookupMessage.mockResolvedValueOnce({ ...selected, sentAt: time(19) }); await unavailable();
  host.retainsHistory.mockReturnValueOnce(false); await unavailable();
  state.user = bob; await unavailable();
  state.user = self;
  host.lookupMessage.mockImplementationOnce(async () => { control.abort(); return selected; });
  await unavailable();
  expect(host.send).not.toHaveBeenCalled();
  expect(await loungeReference(host, selected, true, signal)).toBeUndefined();
});

it('rechecks access after a history page load and reports policy and ambiguous delivery outcomes', async () => {
  const { lounge, state, host, signal } = await fixture(true, true);
  host.searchHistory.mockImplementationOnce(async () => { state.user = undefined; return { messages: [] }; });
  expect(await lounge.perform(read, signal)).toEqual({ status: 'unavailable' });
  state.user = self;
  for (const status of ['muted', 'awaitingReply', 'unconfirmed']) {
    const error = status === 'unconfirmed' ? 'disconnect' : 'client.lounge.' + status;
    host.send.mockRejectedValueOnce(new Error(error));
    expect(await lounge.perform(send, signal)).toEqual({ status });
  }
  expect(host.send).toHaveBeenCalledTimes(3);
});

it('authenticates the client, prevents replay, and expires live access even while the host is online', async () => {
  vi.useFakeTimers();
  const { host, lounge, bytes } = await fixture(false, true);
  const sources = new DiscoverySources(randomUUID);
  const discovery = sources.bindLounge(lounge);
  const upload = submittedAttachment({ kind: 'file', name: 'chat.json', data: Buffer.from(bytes).toString('base64'),
    path: '', discovery });
  expect(remoteAttachments([upload], 'relay')[0].discovery).toEqual(discovery);
  for (const change of [{ allowSend: undefined }, { allowSend: 1 }, { id: bob.id }, { binding: 'forged' }]) {
    expect(() => remoteAttachments([{ ...upload, discovery: { ...discovery, ...change } }], 'relay')).toThrow();
  }
  const event = (requestId = randomUUID()) => ({ requestId,
    challenge: createHash('sha256').update(requestId + ':' + discovery.binding).digest('hex') });
  const received: DiscoveryRequest[] = [];
  const transport = { subscribe: () => () => {}, request: async <T>(body: DiscoveryRequest) => {
    received.push(body);
    return { module: 'lounge', id: lounge.id, ...send } as T;
  } };
  await sources.receive(transport, { ...event(), challenge: 'unknown' });
  const challenge = event();
  await Promise.all([sources.receive(transport, challenge), sources.receive(transport, challenge)]);
  await sources.receive(transport, challenge);
  vi.advanceTimersByTime(REFERENCE_HOURS * 60 * 60 * 1000);
  await sources.receive(transport, event());
  expect(received.map(body => body.action)).toEqual(['claim', 'finish']);
  expect(host.send).toHaveBeenCalledOnce();
});
