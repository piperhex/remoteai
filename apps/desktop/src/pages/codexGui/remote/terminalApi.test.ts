import { afterEach, expect, it, vi } from 'vitest';
import { remoteTerminalApi } from './terminalApi';
import { connectTerminal } from '../../../../../../shared/terminal/connection';
import type { TerminalRead } from '../../../../../../shared/terminal/types';
import { GuiToolUpdates, TOOL_WATCH } from '../../../../../../shared/remote-chat/toolUpdates';

afterEach(() => vi.useRealTimers());

function links(): Parameters<typeof remoteTerminalApi>[1] {
  return Object.assign(vi.fn(async (_id: string, url: string) => url), {
    openOnHost: vi.fn(async (_id: string, _url: string) => {}),
  });
}

it('uses one push stream per shell, preserving the cursor across reconnects, resizes and lease changes', async () => {
  vi.useFakeTimers();
  const requests: Record<string, unknown>[] = [];
  const updates = new GuiToolUpdates(async body => {
    requests.push(structuredClone(body));
    return { watching: true };
  });
  updates.setConnected(true);
  const client = { open: vi.fn(async () => ({ id: 'x', cwd: '/project', shell: 'bash', sharedViewport: true })),
    list: vi.fn(async () => []), read: vi.fn(), watch: updates.watch,
    write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}),
    binaryMode: vi.fn(async () => {}) };
  const api = remoteTerminalApi(client, links());
  const receive = vi.fn();
  const tab = await api.open('/project', { cols: 90, rows: 30 }, receive);
  const first = requests[0];
  expect(first).toMatchObject({ operation: TOOL_WATCH, input: { operation: 'guiTerminalRead', id: 'x', cursor: 0 } });
  updates.receive({ watchId: first.watchId, data: {
    found: true, truncated: true, cursor: 4, events: [{ type: 'output', data: [65] }],
  } });
  expect(receive.mock.calls).toEqual([[{ type: 'reset' }], [{ type: 'output', data: [65] }]]);
  updates.setConnected(false);
  expect(receive).toHaveBeenLastCalledWith({ type: 'connection', connected: false });
  updates.setConnected(true);
  const next = requests.at(-1)!;
  expect(next.input).toMatchObject({ cursor: 4 });
  updates.receive({ watchId: next.watchId, data: { found: true, truncated: false, cursor: 4, events: [] } });
  expect(receive).toHaveBeenLastCalledWith({ type: 'connection', connected: true });
  await api.resize('x', { cols: 100, rows: 45 });
  expect(requests.at(-1)?.input).toMatchObject({ cursor: 4, viewport: { size: { cols: 100, rows: 45 } } });
  await api.binaryMode!('x', 'lease', true);
  expect(requests.at(-1)?.input).toMatchObject({ cursor: 4, token: 'lease' });
  const count = requests.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(requests).toHaveLength(count);
  expect(client.read).not.toHaveBeenCalled();
  const last = requests.at(-1)!;
  tab.detach?.();
  updates.receive({ watchId: last.watchId, data: { found: false } });
  expect(receive).toHaveBeenCalledTimes(4);
});

it('takes a single snapshot when an intermediate PC reports a legacy target', async () => {
  vi.useFakeTimers();
  const request = vi.fn(async (_body: Record<string, unknown>) => ({ watching: true }));
  const updates = new GuiToolUpdates(request);
  updates.setConnected(true);
  const client = { open: vi.fn(async () => ({ id: 'x', cwd: '/project', shell: 'bash' })),
    list: vi.fn(async () => []), watch: updates.watch,
    read: vi.fn(async () => ({ found: true, cursor: 5, truncated: false, events: [] })),
    write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const api = remoteTerminalApi(client, links());
  const tab = await api.open('/project', { cols: 90, rows: 30 }, vi.fn());
  updates.receive({ watchId: request.mock.calls[0][0].watchId, unavailable: true, legacy: true });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(client.read).toHaveBeenCalledExactlyOnceWith('x', 0, undefined);
  await api.write('x', 'pwd\r');
  expect(client.read).toHaveBeenLastCalledWith('x', 5, undefined);
  expect(client.write).toHaveBeenCalledOnce();
  tab.detach?.();
});

it('never converts a failed modern subscription into a timed stream read', async () => {
  vi.useFakeTimers();
  const updates = new GuiToolUpdates(async () => ({ watching: false }));
  updates.setConnected(true);
  const client = { open: vi.fn(async () => ({ id: 'x', cwd: '/project', shell: 'bash' })),
    list: vi.fn(async () => []), read: vi.fn(), watch: updates.watch,
    write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const receive = vi.fn();
  const tab = await remoteTerminalApi(client, links()).open('/project', { cols: 90, rows: 30 }, receive);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(client.read).not.toHaveBeenCalled();
  expect(receive).toHaveBeenCalledWith({ type: 'connection', connected: false });
  tab.detach?.();
});

it('only reads legacy snapshots on attachment or interaction and cancels queued reads on close', async () => {
  vi.useFakeTimers();
  let finish!: (events: TerminalRead) => void;
  const client = { open: vi.fn(async () => ({ id: 'remote', cwd: '/remote', shell: 'bash' })),
    list: vi.fn(async () => []),
    read: vi.fn(() => new Promise<TerminalRead>(resolve => { finish = resolve; })),
    write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const api = remoteTerminalApi(client, links());
  const receive = vi.fn();
  await api.open('/remote', { cols: 90, rows: 30 }, receive);
  await vi.advanceTimersByTimeAsync(1000);
  expect(client.read).toHaveBeenCalledOnce();
  finish({ found: true, cursor: 1, truncated: false, events: [{ type: 'output', data: [0xe4, 0xb8] }] });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(receive).toHaveBeenCalledWith({ type: 'output', data: [0xe4, 0xb8] });
  expect(client.read).toHaveBeenCalledOnce();
  await api.write('remote', 'echo test\r');
  expect(client.read).toHaveBeenCalledTimes(2);
  expect(client.read).toHaveBeenLastCalledWith('remote', 1, undefined);
  await api.resize('remote', { cols: 120, rows: 40 });
  expect(client.write).toHaveBeenCalledWith('remote', 'echo test\r');
  expect(client.resize).toHaveBeenCalledWith('remote', { cols: 120, rows: 40 });
  await api.close('remote');
  finish({ found: true, cursor: 2, truncated: false, events: [{ type: 'output', data: [0xad] }] });
  await vi.advanceTimersByTimeAsync(1000);
  expect(receive).toHaveBeenCalledOnce();
  expect(client.read).toHaveBeenCalledTimes(2);
  expect(client.close).toHaveBeenCalledWith('remote');
});

it('keeps a replacement attachment alive when StrictMode disposes the previous pending attachment', async () => {
  vi.useFakeTimers();
  const info = { id: 'retained', cwd: '/remote', shell: 'bash' };
  const client = { open: vi.fn(async () => info), list: vi.fn(async () => [info]),
    read: vi.fn(async (): Promise<TerminalRead> => ({ found: true, cursor: 0, events: [], truncated: false })),
    write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const api = remoteTerminalApi(client, links());
  const options = { api, session: info, cwd: info.cwd, size: { cols: 80, rows: 24 },
    onEvent: vi.fn(), onReady: vi.fn(), onError: vi.fn() };
  const first = connectTerminal(options);
  first.dispose();
  const second = connectTerminal(options);
  await vi.advanceTimersByTimeAsync(500);
  expect(client.read).toHaveBeenCalledTimes(2);
  await api.write(info.id, 'pwd\r');
  expect(client.read).toHaveBeenCalledTimes(3);
  expect(client.close).not.toHaveBeenCalled();
  expect(client.open).not.toHaveBeenCalled();
  second.dispose();
  const reads = client.read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(client.read).toHaveBeenCalledTimes(reads);
});

it('resumes the same legacy shell on interaction after a failure and detaches without closing it', async () => {
  vi.useFakeTimers();
  const client = { open: vi.fn(async () => ({ id: 'remote', cwd: '/remote', shell: 'bash' })),
    list: vi.fn(async () => []),
    read: vi.fn(async (): Promise<TerminalRead> => { throw new Error('Disconnected'); }),
    write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const receive = vi.fn();
  const api = remoteTerminalApi(client, links());
  await api.open('/remote', { cols: 90, rows: 30 }, receive);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(client.read).toHaveBeenCalledOnce();
  expect(receive).toHaveBeenCalledWith({ type: 'connection', connected: false });
  client.read.mockResolvedValue({ found: true, events: [{ type: 'output', data: [65] }], cursor: 1, truncated: false });
  await api.resize('remote', { cols: 100, rows: 40 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(receive).toHaveBeenCalledWith({ type: 'connection', connected: true });
  expect(receive).toHaveBeenCalledWith({ type: 'output', data: [65] });
  api.detach!('remote');
  const reads = client.read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(client.read).toHaveBeenCalledTimes(reads);
  expect(client.open).toHaveBeenCalledOnce();
  expect(client.close).not.toHaveBeenCalled();
  expect(receive.mock.calls.some(([event]) => event.type === 'exit')).toBe(false);
});
