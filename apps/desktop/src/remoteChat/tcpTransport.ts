import { Channel, invoke } from '@tauri-apps/api/core';
import type { TcpNetwork } from '../../../../shared/remote-chat/tcp/types';
import { desktopTcpCrypto } from './tcpChannel';

export type TcpEvent = { socketId: string } & (
  { type: 'open'; localAddress: string; localPort: number; incoming: boolean }
  | { type: 'data'; data: number[] } | { type: 'closed' }
);
export interface TcpTransport {
  crypto?: TcpNetwork['crypto'];
  open(sessionId: string, generation: number, events: (event: TcpEvent) => void, closed: () => void): Promise<string>;
  invoke<T = void>(command: string, args?: Record<string, unknown>): Promise<T>;
}

export const desktopTcpTransport: TcpTransport = {
  crypto: desktopTcpCrypto,
  open(sessionId, generation, callback) {
    const events = new Channel<TcpEvent>();
    events.onmessage = callback;
    return invoke('remote_tcp_open', { request: { sessionId, generation }, events });
  },
  invoke,
};
