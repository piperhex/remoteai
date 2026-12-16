// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { portProcesses } from '../../../../../shared/port-manager/processes';
import { remotePortClient, remotePortSource, validateOwners, type PortClient, type PortOwner, type PortSource }
  from '../../../../../shared/port-manager/protocol';
import { usePortManager, type PortManager } from '../../../../../shared/port-manager/usePortManager';
import { portFixture } from '../../../../../shared/testing/portFixture';

const row = { port: 3000, pid: 245, protocol: 'TCP', name: 'node.exe', address: '::1', listening: true,
  token: 'f'.repeat(64) } satisfies PortOwner;

it('lists one row per process, port and protocol, retaining multiple owners and merging duplicate addresses', () => {
  const input: PortOwner[] = [
    { ...row, listening: false, token: 'e'.repeat(64) }, row, row, { ...row, port: 80 },
    { ...row, address: '127.0.0.1' }, { ...row, protocol: 'UDP', listening: false },
    { ...row, pid: 1, name: 'system' }, { ...row, pid: 0, token: null, name: '' },
    { ...row, pid: 600, token: null },
  ];
  const { processes, portCount } = portProcesses(input, 'all', '');
  expect(portCount).toBe(2);
  expect(processes.map(process => process.key)).toEqual([
    '80-TCP-245', '3000-TCP-0', '3000-TCP-1', '3000-TCP-245', '3000-TCP-600', '3000-UDP-245',
  ]);
  expect(processes.filter(process => process.target).map(process => process.pid)).toEqual([245, 245, 245]);
  expect(processes[3]).toMatchObject({
    state: 'client.portManager.listening', addresses: ['::1', '127.0.0.1'],
    target: { port: 3000, pid: 245, token: row.token },
  });
  expect(processes[5].state).toBe('client.portManager.bound');
});

it('combines case-insensitive name, port, address and PID searches with protocol filters', () => {
  const rows = validateOwners(portFixture()({ operation: 'guiPortList' }));
  expect(portProcesses(rows, 'UDP', ' NODE ').processes).toEqual([]);
  expect(portProcesses(rows, 'all', ' NoDe ').processes).toHaveLength(2);
  expect(portProcesses(rows, 'TCP', '9452').processes.map(item => item.port)).toEqual([3000, 9229]);
  expect(portProcesses(rows, 'all', '::1').processes.map(item => item.port)).toEqual([3000]);
  expect(portProcesses(rows, 'all', '3000').processes).toHaveLength(2);
  expect(portProcesses(rows, 'UDP', '3000').processes[0].name).toBe('relay.exe');
  expect(portProcesses(rows, 'all', '8080').processes.map(row => row.protocol)).toEqual(['TCP', 'UDP']);
});

it('rejects malformed host replies and never falls back to local commands', () => {
  for (const reply of [null, {}, [null], [{ ...row, port: 0 }], [{ ...row, port: 65536 }],
    [{ ...row, pid: -1 }], [{ ...row, protocol: 'ssh' }], [{ ...row, token: 'forged' }]]) {
    expect(() => validateOwners(reply)).toThrow('client.portManager.loadFailed');
  }
  const client = remotePortClient(vi.fn());
  const device = { name: 'PC', deviceId: 'id', platform: 'windows', online: true };
  expect(remotePortSource().issue).toBe('client.portManager.choose');
  expect(remotePortSource({ ...device, online: false }).issue).toBe('client.portManager.offline');
  expect(remotePortSource(device, { ready: false }, client).issue).toBe('client.portManager.connecting');
  expect(remotePortSource(device, { ready: true }, client).issue).toBe('client.portManager.update');
  expect(remotePortSource(device, { ready: true, portManagerSupported: true }, client).client).toBe(client);
});

function mounted() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  let current: PortManager;
  function Reader({ source }: { source: PortSource }) {
    current = usePortManager(source);
    return null;
  }
  const render = async (client: PortClient) => {
    await act(async () => root.render(<StrictMode><Reader source={{ client }} /></StrictMode>));
  };
  return { render, get: () => current, close: () => act(() => root.unmount()) };
}
afterEach(() => vi.unstubAllGlobals());

it('does not overlap refreshes, apply stale replies or retain a confirmation on device change', async () => {
  let finish!: (value: PortOwner[]) => void;
  const list = vi.fn(() => new Promise<PortOwner[]>(resolve => { finish = resolve; }));
  const end = vi.fn();
  const view = mounted();
  try {
    await view.render({ list, end });
    act(() => { view.get().refresh(); view.get().refresh(); });
    expect(list).toHaveBeenCalledTimes(1);
    await view.render({ list: async () => [row], end });
    await act(async () => finish([{ ...row, port: 80 }]));
    expect(view.get().processes.map(row => row.port)).toEqual([3000]);
    act(() => view.get().select(view.get().processes[0]));
    expect(view.get().pending?.pid).toBe(245);
    await view.render({ list: async () => [], end });
    act(() => view.get().confirm());
    expect(view.get().pending).toBeUndefined();
    expect(end).not.toHaveBeenCalled();
    expect(view.get().status).toBe('client.portManager.empty');
  } finally { view.close(); }
});

it('removes all bindings of the confirmed PID while other owners stay visible during refresh', async () => {
  const other = { ...row, pid: 932, address: '127.0.0.1' };
  let finish!: (rows: PortOwner[]) => void;
  const list = vi.fn().mockResolvedValueOnce([row, other, { ...row, protocol: 'UDP' }, { ...row, port: 3001 }])
    .mockImplementationOnce(() => new Promise<PortOwner[]>(resolve => { finish = resolve; }));
  const view = mounted();
  try {
    await view.render({ list, end: vi.fn().mockResolvedValue(undefined) });
    act(() => view.get().select(view.get().processes[0]));
    await act(async () => view.get().confirm());
    expect(view.get().busy).toBe('read');
    expect(view.get().notice?.key).toBe('client.portManager.ended');
    expect(view.get().rows).toEqual([other]);
    await act(async () => finish([other, { ...row, pid: 933 }]));
    expect(view.get().processes.map(process => process.pid)).toEqual([932, 933]);
    expect(view.get().busy).toBeUndefined();
  } finally { view.close(); }
});

it('cancels without sending, confirms once, maps changed ownership and refreshes after failure', async () => {
  const end = vi.fn().mockRejectedValue(new Error('client.portManager.changed'));
  const list = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([{ ...row, pid: 932 }]);
  const view = mounted();
  try {
    await view.render({ list, end });
    const owner = view.get().processes[0];
    act(() => view.get().select(owner));
    act(() => view.get().cancel());
    act(() => view.get().confirm());
    expect(end).not.toHaveBeenCalled();
    act(() => view.get().select(owner));
    await act(async () => { view.get().confirm(); view.get().confirm(); });
    expect(end).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledWith({ port: 3000, pid: 245, token: row.token });
    expect(view.get().notice).toEqual({ key: 'client.portManager.changed', error: true });
    expect(view.get().processes[0].pid).toBe(932);
    expect(view.get().pending).toBeUndefined();
    expect(list).toHaveBeenCalledTimes(2);
  } finally { view.close(); }
});
