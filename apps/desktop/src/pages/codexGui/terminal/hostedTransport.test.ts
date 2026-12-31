// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { openHostedChannel } from '../../../../../../shared/platform/hostedChannel';
import { terminalApi } from './api';
import { sshApi, sshFiles, closeSsh } from './sshApi';
import type { TerminalEvent } from '../../../../../../shared/terminal/types';
import { getGuiToolWatch } from '../../../../../../shared/remote-chat/toolUpdates';

vi.mock('../../../../../../shared/platform/localBackend', () => ({ isHostedWebApp: true, hasLocalBackend: true }));
vi.mock('../../../../../../shared/platform/hostedChannel', () => ({ openHostedChannel: vi.fn() }));
vi.mock('../../../api/sshProfiles', () => ({ desktopSshProfiles: {} }));
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => false,
  invoke: () => { throw new Error('Native IPC must not be used by the hosted browser'); },
  Channel: class { constructor() { throw new Error('Native channel must not be used by the hosted browser'); } },
}));
afterEach(() => vi.clearAllMocks());
const sshRequest = { endpoint: { host: 'ssh.internal', port: 22 }, username: 'user',
  fingerprint: 'SHA256:verified', password: 'secret', size: { cols: 80, rows: 24 } };
function channel(id: string) {
  const value = { result: { id, cwd: '/project', shell: 'bash' }, request: vi.fn(async (
    _command: string, _args?: Record<string, unknown>,
  ): Promise<unknown> => undefined),
    close: vi.fn(async () => undefined) };
  // Vitest's Mock flattens generic returns to unknown; keep the public generic at the typed wrapper.
  vi.mocked(openHostedChannel).mockResolvedValueOnce({ ...value,
    request: <T,>(command: string, args?: Record<string, unknown>) => value.request(command, args) as Promise<T>,
  });
  return value;
}

it('opens, writes, resizes and closes a hosted local terminal without native IPC', async () => {
  const value = channel('terminal-hosted');
  const listener = vi.fn();
  const size = { cols: 120, rows: 30 };
  const result = await terminalApi.open('/project', size, listener);
  expect(openHostedChannel).toHaveBeenCalledWith(expect.objectContaining({
    command: 'codex_gui_terminal_open', args: { request: { cwd: '/project', size } },
  }));
  await terminalApi.write(result.id, 'echo ok\r');
  await terminalApi.resize(result.id, size);
  expect(value.request).toHaveBeenCalledWith('codex_gui_terminal_command',
    { request: { type: 'write', id: result.id, data: 'echo ok\r' } });
  expect(value.request).toHaveBeenCalledWith('codex_gui_terminal_command',
    { request: { type: 'resize', id: result.id, size } });
  await terminalApi.close(result.id);
  expect(value.close).toHaveBeenCalledOnce();
  await expect(terminalApi.write(result.id, 'later')).rejects.toThrow('client.ssh.closed');
});

it('runs SSH file actions through the owning client channel and refuses unknown sessions', async () => {
  const value = channel('ssh-hosted');
  const result = await sshApi.open(sshRequest, '/project');
  expect(openHostedChannel).toHaveBeenCalledWith(expect.objectContaining({
    command: 'codex_gui_ssh_open', args: { request: sshRequest },
  }));
  await sshFiles(result.id, { type: 'readChunk', path: '/project/readme.txt', offset: 0, length: 32 });
  expect(value.request).toHaveBeenCalledWith('codex_gui_ssh_files', { id: result.id,
    request: { type: 'readChunk', path: '/project/readme.txt', offset: 0, length: 32 } });
  await expect(sshFiles('ssh-other-tab', { type: 'list', path: '/' })).rejects.toThrow('client.ssh.closed');
  await closeSsh(result.id);
  expect(value.close).toHaveBeenCalledOnce();
});

it('delivers SSH metrics only through a child of the owning terminal stream', async () => {
  const parent = channel('ssh-owned');
  const session = await sshApi.open(sshRequest, '/project');
  const child = channel('monitor');
  const receive = vi.fn();
  const unavailable = vi.fn();
  const watch = getGuiToolWatch(sshApi.monitor!)!;
  watch({ id: 'other' }, receive, unavailable);
  expect(unavailable).toHaveBeenCalledOnce();
  const stop = watch({ id: session.id }, receive, unavailable);
  await Promise.resolve();
  const options = vi.mocked(openHostedChannel).mock.calls.at(-1)![0];
  expect(options.command).toBe('hosted_ssh_monitor_open');
  expect(options.parent?.result).toEqual(parent.result);
  expect(options.args).toBeUndefined();
  options.onEvent({ cpu: null }, 'onSample');
  stop();
  options.onEvent({ cpu: 123 }, 'onSample');
  expect(child.close).toHaveBeenCalledOnce();
  expect(receive).toHaveBeenCalledExactlyOnceWith({ cpu: null });
  await closeSsh(session.id);
});

it('reports reconnection separately from exit and releases a naturally exited shell', async () => {
  const value = channel('terminal-exit');
  const listener = vi.fn();
  await terminalApi.open('/project', { cols: 80, rows: 24 }, listener);
  const callbacks = vi.mocked(openHostedChannel).mock.calls[0][0];
  callbacks.onState?.('reconnecting');
  callbacks.onState?.('open');
  expect(listener.mock.calls.map(call => call[0])).toEqual([
    { type: 'connection', connected: false }, { type: 'connection', connected: true },
  ]);
  callbacks.onEvent({ type: 'exit', code: 0 } satisfies TerminalEvent, 'onEvent');
  expect(value.close).toHaveBeenCalledOnce();
  expect(listener).toHaveBeenLastCalledWith({ type: 'exit', code: 0 });
  await expect(terminalApi.write('terminal-exit', 'later')).rejects.toThrow('client.ssh.closed');
});

it('cleans up SSH probe channels even when the host rejects the request', async () => {
  const value = channel('tools');
  value.request.mockRejectedValueOnce(new Error('host key unavailable'));
  await expect(sshApi.probe(sshRequest.endpoint)).rejects.toThrow('host key unavailable');
  expect(openHostedChannel).toHaveBeenCalledWith(expect.objectContaining({ command: 'hosted_ssh_tools_open' }));
  expect(value.request).toHaveBeenCalledWith('codex_gui_ssh_probe', { endpoint: sshRequest.endpoint });
  expect(value.close).toHaveBeenCalledOnce();
});
