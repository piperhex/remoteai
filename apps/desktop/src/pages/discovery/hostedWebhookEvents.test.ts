// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { hostedServer } from '../../api/hostedEvents.test.fixture';
import { subscribeWebhookEvents } from './useDesktopWebhookClient';

// The backend chooses its transport once, when the module is loaded.
vi.hoisted(() => {
  document.head.innerHTML = '<meta name="codex-switch-runtime" content="hosted">';
});
const notifications = vi.hoisted(() => vi.fn());
const native = vi.hoisted(() => ({ emitTo: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => native);
vi.mock('../../../../../shared/webhooks/WebhookAlerts', () => ({ notifyWebhook: notifications }));
vi.mock('../codexGui/preferences', () => ({ initialState: vi.fn() }));
const batch = (sequence: number, ...names: string[]) => ({
  cursor: { streamId: 'host', sequence }, reset: false, events: names.map(name => ({ name, payload: 'pc' })),
});

afterEach(() => {
  document.head.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('delivers hosted inbox pushes, catches up silently on reconnect and leaves project reads to the host', async () => {
  vi.useFakeTimers();
  const sockets = hostedServer((request, socket) => {
    socket.ready();
    socket.batch(request.cursor ? batch(3, 'webhook-message') : batch(0));
  });
  const stop = subscribeWebhookEvents()!;
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].sent).toHaveLength(1);
    expect(notifications).not.toHaveBeenCalled();
    sockets[0].batch(batch(2, 'webhook-message', 'webhook-projects'));
    expect(notifications.mock.calls).toEqual([['webhook-message']]);
    sockets[0].disconnect();
    await vi.advanceTimersByTimeAsync(1500);
    expect(sockets[1].sent[0].cursor).toEqual(batch(2).cursor);
    expect(notifications.mock.calls).toEqual([['webhook-message'], ['webhook-changed']]);
    sockets[1].batch(batch(4, 'webhook-changed'));
    expect(notifications).toHaveBeenCalledTimes(3);
    expect(native.listen).not.toHaveBeenCalled();
    expect(native.emitTo).not.toHaveBeenCalled();
  } finally { stop(); }
  expect(sockets[1].abort.signal.aborted).toBe(true);
});
