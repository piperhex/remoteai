import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RpcRequest } from '../../../../shared/remote-chat/protocol';
import { GuiToolUpdates, TOOL_EVENT, TOOL_WATCH, TOOL_UNWATCH } from '../../../../shared/remote-chat/toolUpdates';
import { ToolUpdateHost, toolRead } from '../remoteChat/toolUpdates';
import { DesktopUpdateHost } from './hostUpdates';

const ice = { operation: 'remoteDesktop', id: 'view-1', action: 'iceCandidates' };
const candidate = { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: null };
const rpc = (body: unknown): RpcRequest => ({ kind: 'request', id: 'id', method: 'request', body });
const start = (input: unknown = ice, watchId = 'watch') => rpc({ operation: TOOL_WATCH, watchId, input });
const stop = (watchId = 'watch') => rpc({ operation: TOOL_UNWATCH, watchId });
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it.each(['main', 'directUpgrade', 'relayStandby'])('uses one viewer subscription for %s, only publishing new ICE', async path => {
  const read = vi.fn<(body: unknown) => Promise<unknown>>().mockResolvedValue({ candidates: [] })
    .mockResolvedValueOnce({ candidates: [] })
    .mockResolvedValueOnce({ candidates: [{ ...candidate, private: 'ignored' }, candidate], sdp: 'ignored' })
    .mockResolvedValueOnce({ candidates: [candidate] })
    .mockResolvedValueOnce({ candidates: [candidate, { candidate: 'candidate:2' }] });
  const host = new ToolUpdateHost(read, async event => {
    expect(event.method).toBe(TOOL_EVENT);
    viewer.receive(event.params);
  });
  const request = vi.fn(async body => host.handle(rpc(body))?.data);
  const viewer = new GuiToolUpdates(request);
  viewer.setConnected(true);
  const target = path === 'main' ? {} : { [path]: { generation: 37 } };
  const receive = vi.fn(), failed = vi.fn();
  const remove = viewer.watch({ ...ice, ...target }, receive, failed);
  await vi.advanceTimersByTimeAsync(2000);
  expect(request).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(9);
  const probe = path === 'main' ? {} : { [path]: { generation: 37, action: 'signal' } };
  for (const [body] of read.mock.calls) {
    expect(body).toEqual({ operation: 'remoteDesktop', action: 'signal', id: ice.id, candidates: [], ...probe });
  }
  expect(receive.mock.calls).toEqual([[{ candidates: [candidate] }], [{ candidates: [{ candidate: 'candidate:2' }] }]]);
  expect(failed).not.toHaveBeenCalled();
  remove();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ operation: TOOL_UNWATCH }));
  expect(vi.getTimerCount()).toBe(0);
  host.close();
});

it('denies mutations, unexpected fields and invalid generations on both owner and desktop-only links', () => {
  const read = vi.fn(), send = vi.fn();
  const hosts = [new ToolUpdateHost(read, send), new DesktopUpdateHost(read, send)];
  const input = [
    { ...ice, id: '../x' }, { ...ice, answer: 'write' }, { ...ice, candidates: [] }, { ...ice, action: 'signal' },
    { ...ice, directUpgrade: { generation: 1, action: 'promote' } },
    { ...ice, directUpgrade: { generation: 1 }, relayStandby: { generation: 1 } },
    { ...ice, relayStandby: { generation: 1, answer: 'write' } },
    ...[0, -1, null, '1', 1.25, 1_000_001, NaN].map(generation => ({ ...ice, directUpgrade: { generation } })),
    { ...ice, action: 'security', change: { muteHost: true } }, { ...ice, action: 'privacy' },
    { ...ice, action: 'inputFocus', command: 'write' }, { ...ice, action: 'permissions' },
    { operation: 'agentProjectForward', deviceId: '11111111-1111-1111-1111-111111111111', input: ice },
  ];
  for (const value of input) {
    expect(() => toolRead(value)).toThrow();
    for (const host of hosts) expect(host.handle(start(value))?.data).toEqual({ watching: false });
  }
  expect(read).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  hosts.forEach(host => host.close());
});

it('shares each drain, guards watch IDs and stops in-flight work on unwatch, display replacement or disconnect', async () => {
  let resolve!: (value: unknown) => void;
  const read = vi.fn(() => new Promise(done => { resolve = done; }));
  const send = vi.fn(async () => {});
  const host = new DesktopUpdateHost(read, send);
  for (const watchId of ['first', 'second']) expect(host.handle(start(ice, watchId))?.data).toEqual({ watching: true });
  expect(host.handle(start({ ...ice, id: 'other' }, 'first'))?.data).toEqual({ watching: false });
  host.handle(stop('first'));
  await vi.advanceTimersByTimeAsync(2500);
  expect(read).toHaveBeenCalledOnce();
  resolve({ candidates: [candidate] });
  await vi.advanceTimersByTimeAsync(250);
  expect(send).toHaveBeenCalledExactlyOnceWith({ method: TOOL_EVENT,
    params: { watchId: 'second', data: { candidates: [candidate] } } });
  const drop = (action: string) => host.handle(rpc({ action, operation: ice.operation, id: ice.id }));
  expect(drop('close')).toBeUndefined();
  expect(host.size).toBe(0);
  resolve({ candidates: [{ candidate: 'late' }] });
  host.handle(start());
  expect(drop('open')).toBeUndefined();
  expect(host.size).toBe(0);
  resolve({ candidates: [candidate] });
  host.handle(start());
  host.close();
  resolve({ candidates: [candidate] });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('limits pending reads and releases abandoned ICE attempts without publishing late data', async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise(done => { finish = done; });
  const read = vi.fn(() => pending);
  const send = vi.fn(async () => {});
  const host = new DesktopUpdateHost(read, send);
  for (let n = 0; n < 16; n++) {
    expect(host.handle(start({ ...ice, id: 'view-' + n }, 'watch-' + n))?.data).toEqual({ watching: true });
  }
  expect(host.handle(start())?.data).toEqual({ watching: false });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(host.size).toBe(0);
  expect(host.handle(start())?.data).toEqual({ watching: false });
  expect(read).toHaveBeenCalledTimes(16);
  finish({ candidates: [candidate] });
  await vi.advanceTimersByTimeAsync(0);
  expect(send).not.toHaveBeenCalled();
  expect(host.handle(start())?.data).toEqual({ watching: true });
  host.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('deduplicates read-only state snapshots and reports a failed ICE source only to its own watchers', async () => {
  const read = vi.fn(async (body: Record<string, unknown>) => body.action === 'signal'
    ? { candidates: Array(129).fill(candidate) } : { muteHost: false });
  const send = vi.fn(async () => {});
  const host = new DesktopUpdateHost(read, send);
  host.handle(start({ ...ice, action: 'security' }, 'state'));
  host.handle(start());
  await vi.advanceTimersByTimeAsync(6000);
  expect(read).toHaveBeenCalledWith({ ...ice, action: 'security', change: {} });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith({ method: TOOL_EVENT, params: { watchId: 'watch', unavailable: true } });
  expect(send).toHaveBeenCalledWith({ method: TOOL_EVENT, params: { watchId: 'state', data: { muteHost: false } } });
  expect(host.size).toBe(1);
  host.close();
  expect(vi.getTimerCount()).toBe(0);
});
