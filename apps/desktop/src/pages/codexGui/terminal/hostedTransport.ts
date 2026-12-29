import { invoke as nativeInvoke } from '@tauri-apps/api/core';
import { isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { openHostedChannel, type HostedChannel } from '../../../../../../shared/platform/hostedChannel';
import type { TerminalEvent, TerminalInfo } from '../../../../../../shared/terminal/types';

const sessions = new Map<string, { channel: HostedChannel<TerminalInfo>; closing: boolean }>();

export async function openHostedTerminal(command: string, request: object, onEvent: (event: TerminalEvent) => void) {
  let ended = false;
  let id: string | undefined;
  let channel: HostedChannel<TerminalInfo> | undefined;
  const release = () => {
    if (id) sessions.delete(id);
    void channel?.close().catch(() => undefined);
  };
  channel = await openHostedChannel<TerminalInfo, TerminalEvent>({
    command, args: { request },
    onEvent(event) {
      if (event.type === 'exit') { ended = true; release(); }
      onEvent(event);
    },
    onState(state, reason) {
      if (ended || id && sessions.get(id)?.closing) return;
      if (state === 'closed') {
        ended = true;
        if (reason) onEvent({ type: 'error', message: reason });
        onEvent({ type: 'exit', code: null });
        if (id) sessions.delete(id);
      } else onEvent({ type: 'connection', connected: state === 'open' });
    },
  });
  id = channel.result.id;
  if (ended) release();
  else sessions.set(id, { channel, closing: false });
  return channel.result;
}

export function terminalInvoke<T = void>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!isHostedWebApp) return nativeInvoke<T>(command, args);
  const request = args.request as { id?: string } | undefined;
  const id = typeof args.id === 'string' ? args.id : request?.id;
  const session = id ? sessions.get(id) : undefined;
  if (!session) return Promise.reject(new Error('client.ssh.closed'));
  return session.channel.request<T>(command, args);
}

export async function closeHostedTerminal(id: string) {
  const session = sessions.get(id);
  if (!session) return;
  session.closing = true;
  try { await session.channel.close(); }
  finally { sessions.delete(id); }
}

/** The child receives only metrics for its authenticated parent SSH channel. */
export function watchHostedSsh<T>(id: string, receive: (data: T) => void, unavailable: () => void) {
  const session = sessions.get(id);
  if (!session || session.closing) { unavailable(); return () => {}; }
  let stopped = false;
  let channel: HostedChannel<null> | undefined;
  const failed = () => {
    if (stopped) return;
    stopped = true;
    unavailable();
  };
  void openHostedChannel<null, T>({
    parent: session.channel, command: 'hosted_ssh_monitor_open',
    onEvent: sample => { if (!stopped && sessions.get(id) === session) receive(sample); },
    onState: state => { if (state === 'closed') failed(); },
  }).then(opened => {
    if (stopped) void opened.close().catch(() => undefined);
    else channel = opened;
  }).catch(failed);
  return () => { stopped = true; void channel?.close().catch(() => undefined); };
}

export async function sshToolInvoke<T = void>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!isHostedWebApp) return nativeInvoke<T>(command, args);
  const channel = await openHostedChannel<null, never>({ command: 'hosted_ssh_tools_open', onEvent: () => {} });
  try { return await channel.request<T>(command, args); }
  finally {
    // Closing is best effort after a disconnected response; the server lease remains the final owner.
    await channel.close().catch(() => undefined);
  }
}
