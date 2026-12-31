// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { CliController } from '../../../shared/cli-gui/controller';
import { createCliGuiFixture } from '../e2e/cli-gui-fixture';
import { hostedServer } from '../src/api/hostedEvents.test.fixture';

afterEach(() => {
  document.head.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('recovers a missed CLI completion exactly once when hosted delivery reconnects', async () => {
  vi.useFakeTimers();
  document.head.innerHTML = '<meta name="codex-switch-runtime" content="hosted">';
  const { localCliTransport } = await import('../../../shared/cli-gui/localTransport');
  let sequence = 0;
  const sockets = hostedServer((_, socket) => {
    socket.ready();
    socket.batch({ cursor: { streamId: 'host', sequence }, reset: false, events: [] });
  });
  const fixture = createCliGuiFixture();
  const controller = new CliController({ ...localCliTransport, request: fixture.transport.request });
  const stop = controller.start();
  try {
    await controller.refresh();
    const session = controller.getSnapshot().sessions.find(value => value.engine === 'claude')!;
    controller.open(session);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    const entries = controller.getSnapshot().history!.entries;
    fixture.setHistory('claude', entries, 'running');
    sockets[0].batch({ cursor: { streamId: 'host', sequence: ++sequence }, reset: false, events: [
      { name: 'codex-gui-event', payload: { method: 'cliGui/changed',
        params: { changes: [{ engine: 'claude', id: session.id, history: true }] } } },
    ] });
    await vi.advanceTimersByTimeAsync(80);
    expect(controller.getSnapshot().history?.session.status).toBe('running');
    fixture.calls.length = 0;
    sockets[0].disconnect();
    fixture.setHistory('claude', entries, 'idle');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].sent).toHaveLength(1);
    expect(sockets[1].sent[0].cursor).toEqual({ streamId: 'host', sequence });
    expect(controller.getSnapshot().history?.session.status).toBe('idle');
    expect(fixture.calls.filter(call => call.action === 'read')).toHaveLength(1);
    expect(fixture.calls.filter(call => call.action === 'status')).toHaveLength(2);
  } finally { stop(); }
  expect(sockets[1].abort.signal.aborted).toBe(true);
});
