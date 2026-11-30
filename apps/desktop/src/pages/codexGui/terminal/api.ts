import { Channel, invoke } from "@tauri-apps/api/core";
import { sshApi, attachSsh, closeSsh } from './sshApi';
import { isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { openHostedTerminal, terminalInvoke, closeHostedTerminal } from './hostedTransport';
import { localTerminalFiles } from './pathFiles';

import type { TerminalSize, TerminalInfo, TerminalEvent, TerminalLaunchOptions } from '../../../../../../shared/terminal/types';
export type { TerminalSize, TerminalInfo, TerminalEvent, TerminalApi } from '../../../../../../shared/terminal/types';

export const terminalApi = {
  files: localTerminalFiles,
  ssh: sshApi,
  ...(isHostedWebApp ? { openLinkOnHost: (id: string, url: string) =>
    terminalInvoke<void>('hosted_terminal_open_link', { id, url }) } : {}),
  attach: (info: TerminalInfo, _size: TerminalSize, onEvent: (event: TerminalEvent) => void) => attachSsh(info, onEvent),
  open(cwd: string, size: TerminalSize, onEvent: (event: TerminalEvent) => void, options?: TerminalLaunchOptions) {
    if (isHostedWebApp) return openHostedTerminal('codex_gui_terminal_open', { cwd: cwd || null, size, ...options }, onEvent);
    const onEventChannel = new Channel<TerminalEvent>();
    onEventChannel.onmessage = onEvent;
    return invoke<TerminalInfo>("codex_gui_terminal_open", {
      request: { cwd: cwd || null, size, ...options }, onEvent: onEventChannel,
    });
  },
  write: (id: string, data: string) => terminalInvoke<void>(commandName(id), {
    request: { type: "write", id, data },
  }),
  writeBinary: (id: string, data: number[]) => terminalInvoke<void>('codex_gui_ssh_command', {
    request: { type: 'writeBinary', id, data },
  }),
  outputFlow: (id: string, enabled: boolean) => terminalInvoke<void>('codex_gui_ssh_command', {
    request: { type: 'outputFlow', id, enabled },
  }),
  outputAck: (id: string, bytes: number) => terminalInvoke<void>('codex_gui_ssh_command', {
    request: { type: 'outputAck', id, bytes },
  }),
  resize: (id: string, size: TerminalSize) => terminalInvoke<void>(commandName(id), {
    request: { type: "resize", id, size },
  }),
  close: (id: string) => id.startsWith('ssh-') ? closeSsh(id)
    : isHostedWebApp ? closeHostedTerminal(id)
      : invoke<void>("codex_gui_terminal_command", { request: { type: "close", id } }),
};

const commandName = (id: string) => id.startsWith('ssh-') ? 'codex_gui_ssh_command' : 'codex_gui_terminal_command';
