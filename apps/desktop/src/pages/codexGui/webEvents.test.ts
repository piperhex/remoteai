// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hostedServer, type ClientSocket } from '../../api/hostedEvents.test.fixture';

const native = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => native);
const stops: Array<() => void> = [];
const batch = (sequence: number, events: unknown[] = [], reset = false) =>
  ({ cursor: { streamId: 'host', sequence }, events, reset });
let initial = batch(0);
let sockets: ClientSocket[];
const subscribe = async () => (await import('../../../../../shared/conversation/webEvents')).subscribeGuiEvent;
beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks(); vi.useFakeTimers();
  sessionStorage.clear(); localStorage.clear();
  document.head.innerHTML = '<meta name="codex-switch-runtime" content="hosted">';
  initial = batch(0);
  sockets = hostedServer((_, socket) => {
    if (socket.sent.length === 1) { socket.ready(); socket.batch(initial); }
  });
});
afterEach(() => {
  stops.splice(0).forEach(stop => stop());
  document.head.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('shares one socket, establishes a cursor before connect and stays silent between pushes', async () => {
  const subscribeGuiEvent = await subscribe();
  const gui = vi.fn(), install = vi.fn();
  stops.push(...await Promise.all([
    subscribeGuiEvent('codex-gui-event', gui), subscribeGuiEvent('codex-gui-download', install),
  ]));
  expect(sockets).toHaveLength(1);
  expect(sockets[0].sent[0]).toEqual({ type: 'subscribe', channel: 'gui', viewedThreads: [] });
  sockets[0].batch(batch(2, [
    { name: 'codex-gui-event', payload: { method: 'turn/started' } },
    { name: 'codex-gui-download', payload: { downloaded: 100 } },
  ]));
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(sockets[0].sent).toHaveLength(1);
  expect(gui).toHaveBeenCalledWith({ method: 'turn/started' });
  expect(install).toHaveBeenCalledWith({ downloaded: 100 });
});

it('only sends new thread selections on change and closes after the final subscriber leaves', async () => {
  const subscribeGuiEvent = await subscribe();
  const { watchConversation } = await import('../../../../../shared/conversation/viewedThreads');
  const owner = {};
  const stop = await subscribeGuiEvent('codex-gui-event', vi.fn());
  const stopDownload = await subscribeGuiEvent('codex-gui-download', vi.fn());
  await watchConversation(owner, 'thread');
  await watchConversation(owner, 'thread');
  expect(sockets[0].sent).toHaveLength(2);
  expect(sockets[0].sent[1].viewedThreads).toEqual(['thread']);
  stop();
  expect(sockets[0].abort.signal.aborted).toBe(false);
  stopDownload();
  expect(sockets[0].abort.signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(1);
});

it('reports loss, reconnects at the saved cursor and resynchronizes only authoritative state on a gap', async () => {
  const subscribeGuiEvent = await subscribe();
  const receive = vi.fn();
  const restored = vi.fn();
  stops.push(await subscribeGuiEvent('codex-gui-event', receive));
  stops.push(await subscribeGuiEvent('hosted-events-restored', restored));
  sockets[0].batch(batch(4));
  sockets[0].disconnect();
  expect(receive).toHaveBeenLastCalledWith({ method: 'connection/closed', params: {} });
  initial = batch(5, [{ name: 'codex-gui-event', payload: 'stale' }]);
  await vi.advanceTimersByTimeAsync(1500);
  expect(sockets[1].sent[0].cursor).toEqual(batch(4).cursor);
  expect(receive).toHaveBeenLastCalledWith({ method: 'connection/restored', params: {} });
  expect(receive).not.toHaveBeenCalledWith('stale');
  expect(restored).toHaveBeenCalledOnce();
  receive.mockClear();
  sockets[1].batch(batch(99, [], true));
  expect(receive.mock.calls.map(([event]) => event.method)).toEqual(['connection/closed', 'connection/restored']);
  expect(restored).toHaveBeenCalledTimes(2);
  expect(restored).toHaveBeenLastCalledWith(undefined);
  sockets[1].batch({ ...batch(0, [], true), cursor: { sequence: 0, streamId: 'replacement' } });
  expect(restored).toHaveBeenLastCalledWith({ restarted: true });
});

it('cleans up a rejected initial subscription and allows retry', async () => {
  const subscribeGuiEvent = await subscribe();
  const rejected = hostedServer((_, client) => client.disconnect());
  await expect(subscribeGuiEvent('codex-gui-event', vi.fn())).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(5000);
  expect(rejected).toHaveLength(1);
  const accepted = hostedServer((_, client) => { client.ready(); client.batch(batch(0)); });
  stops.push(await subscribeGuiEvent('codex-gui-event', vi.fn()));
  expect(accepted).toHaveLength(1);
});

it('replays completion after a transient disconnect but never after an event-log reset', async () => {
  const subscribeGuiEvent = await subscribe();
  const complete = vi.fn();
  stops.push(await subscribeGuiEvent('codex-gui-completion', complete));
  sockets[0].disconnect();
  const event = { name: 'codex-gui-completion', payload: { requestId: 'reply', threadId: 'thread' } };
  initial = batch(1, [event]);
  await vi.advanceTimersByTimeAsync(1500);
  expect(complete).toHaveBeenCalledExactlyOnceWith(event.payload);
  sockets[1].batch(batch(20, [event], true));
  expect(complete).toHaveBeenCalledOnce();
});

it('preserves native desktop subscriptions', async () => {
  document.head.innerHTML = '';
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  const subscribeGuiEvent = await subscribe();
  native.listen.mockResolvedValue(vi.fn());
  stops.push(await subscribeGuiEvent('codex-gui-event', vi.fn()));
  expect(native.listen).toHaveBeenCalledWith('codex-gui-event', expect.any(Function));
  expect(sockets).toHaveLength(0);
});

it('isolates a replacement subscription from an old connection and duplicate cleanup', async () => {
  const subscribeGuiEvent = await subscribe();
  const previous = await subscribeGuiEvent('providers-changed', vi.fn());
  previous();
  const receive = vi.fn();
  stops.push(await subscribeGuiEvent('providers-changed', receive));
  previous();
  sockets[0].batch(batch(1, [{ name: 'providers-changed', payload: 'old' }]));
  sockets[1].batch(batch(1, [{ name: 'providers-changed', payload: 'new' }]));
  expect(receive).toHaveBeenCalledExactlyOnceWith('new');
});

it('recovers an initial transport failure with one fallback and no business polling', async () => {
  const { listenGuiEvent } = await import('../../../../../shared/conversation/backendEvents');
  const unavailable = vi.fn(), ready = vi.fn(), receive = vi.fn();
  const attempts = hostedServer((_, client) => {
    if (attempts.length < 3) { client.disconnect(); return; }
    client.ready(); client.batch(batch(0));
  });
  const stop = listenGuiEvent('gui-tool-updated', receive, { ready, unavailable });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(attempts).toHaveLength(3);
  expect(unavailable).toHaveBeenCalledOnce();
  expect(ready).toHaveBeenCalledOnce();
  attempts[2].batch(batch(1, [{ name: 'gui-tool-updated', payload: 'latest' }]));
  expect(receive).toHaveBeenCalledExactlyOnceWith('latest');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(attempts[2].sent).toHaveLength(1);
  stop();
  expect(attempts[2].abort.signal.aborted).toBe(true);
});

it('does not retry a policy rejection or fall back to reads after a denied handshake', async () => {
  const { listenGuiEvent } = await import('../../../../../shared/conversation/backendEvents');
  const unavailable = vi.fn(), failed = vi.fn(), restored = vi.fn();
  const attempts = hostedServer((_, client) => client.disconnect(1008));
  stops.push(listenGuiEvent('gui-tool-updated', vi.fn(), { unavailable, failed, restored }));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(attempts).toHaveLength(1);
  expect(failed).toHaveBeenCalledOnce();
  expect(restored).not.toHaveBeenCalled();
  expect(unavailable).not.toHaveBeenCalled();
});

it('recovers missed state once for an initial retry and each subsequent replay gap', async () => {
  const { listenGuiEvent } = await import('../../../../../shared/conversation/backendEvents');
  const restored = vi.fn(), ready = vi.fn(), failed = vi.fn(), receive = vi.fn();
  const attempts = hostedServer((_, client) => {
    if (attempts.length < 3) { client.disconnect(); return; }
    client.ready(); client.batch(batch(1));
  });
  const stop = listenGuiEvent('codex-gui-queue-changed', receive, { failed, restored });
  const other = listenGuiEvent('codex-gui-account-changed', vi.fn(), { ready, restored: ready });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(failed).toHaveBeenCalledOnce();
  expect(ready).toHaveBeenCalledOnce();
  expect(restored).toHaveBeenCalledOnce();
  const active = attempts.at(-1)!;
  active.batch(batch(2, [{ name: 'codex-gui-queue-changed', payload: 3 }]));
  expect(receive).toHaveBeenCalledExactlyOnceWith(3);
  active.batch(batch(4, [], true));
  expect(ready).toHaveBeenCalledTimes(2);
  expect(restored).toHaveBeenCalledTimes(2);
  stop();
  active.batch(batch(6, [], true));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(restored).toHaveBeenCalledTimes(2);
  expect(ready).toHaveBeenCalledTimes(3);
  other();
  expect(active.abort.signal.aborted).toBe(true);
});
