// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { ChatOperations } from './operations';
import { guiComposer } from '../pages/codexGui/composerBridge';
import { remoteTerminals } from './terminals';
import { guiApi } from '../../../../shared/conversation/api';
import { summarizeTools } from '../../../../shared/conversation/toolDetails';
import { viewedThreadIds } from '../../../../shared/conversation/viewedThreads';
import { applyHistoryDelta } from '../../../../shared/remote-chat/historySync';
import { pagedReviewEvent } from '../../../../shared/conversation/savedReview';
import { conversation, reduceConversation } from '../../../../shared/conversation/events';
import { updateThread } from '../../../../shared/remote-chat/client/events';
import type { PagedHistoryDelta } from '../../../../shared/remote-chat/historyPage';
import type { GuiEvent, Item, Thread } from '../../../../shared/conversation/types';

vi.mock('../api/backend', () => ({ isHostedWebApp: false, invoke: vi.fn(), hasLocalBackend: false, isDesktopApp: false }));
vi.mock('../../../../shared/platform/localBackend', async () => await import('../api/backend'));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { request: vi.fn() } }));

const item: Item = { id: 'command', type: 'commandExecution', status: 'inProgress',
  command: 'npm test -- --runInBand', aggregatedOutput: 'private output'.repeat(100_000) };
const thread: Thread = { id: 'chat', cwd: '', preview: '', updatedAt: 0,
  turns: [{ id: 'turn', status: 'inProgress', items: [item] }] };
const started: GuiEvent = { method: 'item/started', params: { threadId: 'chat', turnId: 'turn', item } };
const hosts: ChatOperations[] = [];
it('applies delayed review data to the completed turn across local and remote viewers', () => {
  const first = { id: 'first', items: [item], status: 'completed', diff: '+live', completedAt: 15 };
  const next = { id: 'next', items: [], status: 'inProgress' };
  const snapshot = { ...thread, turns: [first, next] };
  const update: GuiEvent = { method: 'turn/review/updated', params: { threadId: thread.id,
    review: { turnId: first.id, fields: { savedReviewResult: 'net', reviewHasEdits: true,
      workspaceObservation: { paths: ['file'], complete: true } } } } };
  const paged = pagedReviewEvent(update);
  const local = reduceConversation(conversation(snapshot), paged);
  expect(local.activeTurn).toBe(next.id);
  const remote = updateThread(snapshot, paged);
  for (const turns of [local.turns, remote.turns!]) {
    expect(turns[0]).toMatchObject({ id: first.id, items: [item], status: 'completed', reviewDeferred: 'net',
      completedAt: 15, diff: undefined, workspaceObservation: { paths: ['file'], complete: true } });
    expect(turns[1]).toMatchObject(next);
  }
  expect(updateThread(snapshot, update).turns![0].diff).toBe('+live');
  expect(updateThread({ ...thread, turns: [next] }, paged).turns).toEqual([next]);
  expect(reduceConversation(conversation({ ...thread, turns: [next] }), paged).turns.map(t => t.id)).toEqual(['next']);
});
afterEach(() => { hosts.splice(0).forEach(host => host.release()); vi.restoreAllMocks(); vi.clearAllMocks(); });

function fixture() {
  const host = new ChatOperations();
  hosts.push(host);
  let sequence = 0;
  vi.mocked(guiApi.request).mockImplementation(async request => {
    if (request.operation === 'toolDetails') return { item } as never;
    return { thread: request.operation === 'read' && request.includeToolDetails
      ? thread : summarizeTools(thread) } as never;
  });
  const request = (session: string, body: object) => host.execute({ kind: 'request',
    id: `view:${++sequence}`, method: 'request', body }, 'relay', session, 'shared-account');
  return { host, request };
}

it('keeps side questions on their parent view and away from other sessions and history', async () => {
  const { host, request } = fixture();
  await request('pc', { operation: 'viewThread', threadId: 'main', deferToolDetails: true });
  await request('other', { operation: 'viewThread', threadId: 'another' });
  const read = { operation: 'sideChat', action: 'read', threadId: 'main', sideId: 'child' };
  const page = { thread: { id: 'child', turns: [] }, nextCursor: null };
  vi.mocked(guiApi.request).mockResolvedValueOnce(page);
  expect((await request('pc', read)).data).toEqual(page);
  expect(guiApi.request).toHaveBeenCalledWith(read);
  expect(viewedThreadIds()).toContain('main');
  expect(viewedThreadIds()).not.toContain('child');
  const event = { method: 'thread/sideChat', params: { threadId: 'main', sideChat: {
    method: 'item/agentMessage/delta', params: { threadId: 'child', delta: 'only in the side chat' },
  } } };
  expect(host.views.event('pc', host.prepareEvent(event))).toEqual(event);
  expect(host.views.event('other', host.prepareEvent(event))).toBeUndefined();
  expect(host.views.event('unselected', event)).toBeUndefined();
});

it('keeps side access and approval replies scoped to the attached thread through the remote host', async () => {
  const { host, request } = fixture();
  await request('phone', { operation: 'viewThread', threadId: 'main' });
  await request('other', { operation: 'viewThread', threadId: 'another' });
  const validate = vi.spyOn(guiComposer, 'validateSend').mockResolvedValue({
    model: 'model', effort: 'high', access: 'workspace-write',
  });
  const base = { operation: 'sideChat', threadId: 'main', sideId: 'child' };
  const prompt = { ...base, action: 'send', localTools: true, text: 'question', access: 'read-only' };
  vi.mocked(guiApi.request).mockResolvedValueOnce({ turn: { id: 'turn', items: [], status: 'inProgress' } });
  expect((await request('phone', prompt)).error).toBeUndefined();
  expect(guiApi.request).toHaveBeenLastCalledWith({ ...prompt, model: 'model', effort: 'high', transferMode: 'relay' });
  const approval = { method: 'thread/sideChat', params: { threadId: 'main', sideChat: {
    id: 17, method: 'item/commandExecution/requestApproval', params: { threadId: 'child', turnId: 'turn' },
  } } };
  const prepared = host.prepareEvent(approval);
  expect(host.views.event('phone', prepared)).toEqual(approval);
  expect(host.views.event('other', prepared)).toBeUndefined();
  const reply = { ...base, action: 'respond', requestId: 17, decision: 'decline' };
  vi.mocked(guiApi.request).mockResolvedValueOnce({});
  expect((await request('phone', reply)).error).toBeUndefined();
  expect(guiApi.request).toHaveBeenLastCalledWith(reply);
  expect(validate).toHaveBeenCalledOnce();
});

it('replaces side images with the same child-scoped reference in live events and history', async () => {
  const { host, request } = fixture();
  const url = 'data:image/png;base64,iVBORw0KGgo=';
  const item = { id: 'photo', type: 'userMessage', content: [{ type: 'image', url }] };
  const turn = { id: 't', status: 'completed', items: [item] };
  const event = host.prepareEvent({ method: 'thread/sideChat', params: { threadId: 'main',
    sideChat: { method: 'item/completed', params: { threadId: 'child', item } } } });
  const reference = (event.params.sideChat?.params.item?.content?.[0] as { url: string }).url;
  expect(reference).toMatch(/^chat-image:\/\/[a-f0-9]{64}$/);
  expect(JSON.stringify(event)).not.toContain(url);
  vi.mocked(guiApi.request).mockResolvedValueOnce({ thread: { id: 'child', turns: [turn] }, nextCursor: null });
  const result = await request('pc', { operation: 'sideChat', action: 'read', threadId: 'main', sideId: 'child' });
  expect(JSON.stringify(result.data)).toContain(reference);
  expect(JSON.stringify(result.data)).not.toContain(url);
  vi.mocked(guiApi.request).mockResolvedValueOnce({ url });
  const image = await request('pc', { operation: 'imagePreview', threadId: 'child', source: reference });
  expect(image.data).toEqual({ url });
  expect(guiApi.request).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 'child', source: url }));
});

it('only clears the exact conversation, turn and error even when two viewers share an event stream', () => {
  const retry = { errorId: 'failure', attempt: 2, retryAtMs: Date.now() + 3000 };
  const snapshot = { ...thread, turns: [{ id: 'turn', status: 'failed', items: [], connectionRetry: retry }] };
  const local = conversation(snapshot);
  const params = { threadId: thread.id, turnId: 'turn', errorId: retry.errorId };
  const method = 'turn/connectionRetry/cleared';
  for (const other of [{ threadId: 'other' }, { turnId: 'unloaded' }, { errorId: 'previous' }]) {
    const event = { method, params: { ...params, ...other } };
    expect(reduceConversation(local, event).turns).toBe(local.turns);
    expect(updateThread(snapshot, event)).toBe(snapshot);
  }
  expect(reduceConversation(local, { method, params }).turns[0].connectionRetry).toBeUndefined();
  expect(updateThread(snapshot, { method, params }).turns![0].connectionRetry).toBeUndefined();
  expect(snapshot.turns[0].connectionRetry).toBe(retry);
});

it('relays a scoped retry cancellation and the matching notification to all active viewers', async () => {
  const { host, request } = fixture();
  const target = { threadId: thread.id, turnId: 'turn', errorId: 'connection-error' };
  const cancel = { operation: 'retryStream', ...target, cancel: true };
  vi.mocked(guiApi.request).mockResolvedValueOnce(true);
  expect((await request('pc', cancel)).data).toBe(true);
  expect(guiApi.request).toHaveBeenCalledWith(cancel);
  const event = { method: 'turn/connectionRetry/cleared', params: target };
  for (const session of ['pc', 'web', 'phone']) {
    await request(session, { operation: 'viewThread', threadId: thread.id, deferToolDetails: true });
    expect(host.views.event(session, host.prepareEvent(event))).toEqual(event);
  }
});

it('preserves inline review data for legacy clients and pages reviews for capable viewers', async () => {
  const { request } = fixture();
  for (const [session, options] of [['desktop', { pagedTurnReviews: true }], ['phone', {}]] as const) {
    await request(session, { operation: 'syncHistory', threadId: 'chat', ...options });
    expect(guiApi.request).toHaveBeenLastCalledWith(expect.objectContaining({
      operation: 'read', pagedTurnReviews: session === 'desktop',
    }));
  }
  const event: GuiEvent = { method: 'turn/completed', params: { threadId: 'chat',
    turn: { id: 'turn', status: 'completed', items: [], diff: '+line', savedReviewResult: 'net' } } };
  expect(pagedReviewEvent(event).params.turn).toMatchObject({ reviewDeferred: 'net', diff: undefined });
  expect(event.params.turn?.diff).toBe('+line');
});

it.each(['pc', 'web', 'mobile-web'])('delivers the running summary to %s before completion without details', async session => {
  const { host, request } = fixture();
  await request(session, { operation: 'viewThread', threadId: 'chat', deferToolDetails: true });
  const received = host.views.event(session, host.prepareEvent(started));
  expect(received?.params.item).toMatchObject({ status: 'inProgress', commandPreview: item.command,
    detailsRef: { threadId: 'chat', turnId: 'turn', itemId: 'command' } });
  expect(received?.params.item?.command).toBeUndefined();
  expect(received?.params.item?.aggregatedOutput).toBeUndefined();
  expect(guiApi.request).not.toHaveBeenCalled();
  expect(host.views.event(session, { method: 'item/commandExecution/outputDelta',
    params: { threadId: 'chat', turnId: 'turn', itemId: 'command', delta: 'private output' } })).toBeUndefined();
  const opened = await request(session, { operation: 'toolDetails', ...received!.params.item!.detailsRef });
  expect(opened.data).toEqual({ item });
});

it('keeps terminal ownership stable when the connection changes', async () => {
  const terminalRequest = vi.spyOn(remoteTerminals, 'request').mockResolvedValue([]);
  const { request } = fixture();
  const body = { operation: 'guiTerminalList' };
  await request('before-reconnect', body);
  await request('after-reconnect', body);
  expect(terminalRequest.mock.calls).toEqual([[body, 'shared-account'], [body, 'shared-account']]);
});

it('keeps same-account PC and legacy phone histories independent and releases only one connection', async () => {
  const { host, request } = fixture();
  await request('pc', { operation: 'viewThread', threadId: 'other', deferToolDetails: true });
  const phone = await request('phone', { operation: 'syncHistory', threadId: 'chat' });
  expect(phone.error).toBeUndefined();
  const restored = applyHistoryDelta({ ...thread, turns: [] }, phone.data as PagedHistoryDelta);
  expect(restored.turns![0].items[0].command).toBe(item.command);
  expect(restored.turns![0].items[0].aggregatedOutput).toBe(item.aggregatedOutput);
  expect(host.views.event('phone', started)).toEqual(started);
  expect(viewedThreadIds().sort()).toEqual(['chat', 'other']);
  host.release('pc');
  expect(viewedThreadIds()).toEqual(['chat']);
  host.release('phone');
  expect(viewedThreadIds()).toEqual([]);
});
