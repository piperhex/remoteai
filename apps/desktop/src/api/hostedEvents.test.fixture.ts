import { vi } from 'vitest';

export interface Reader { id: string; token: string; cursor: number }
export interface Subscription {
  type: string;
  channel: 'gui' | 'streams';
  streams: Reader[];
  cursor?: { streamId: string; sequence: number };
  viewedThreads?: string[];
  accessKey?: string;
}

export function hostedServer(receive: (message: Subscription, client: ClientSocket) => void) {
  const clients: ClientSocket[] = [];
  vi.stubGlobal('WebSocket', class extends ClientSocket {
    constructor(url: string) {
      super(url, receive);
      clients.push(this);
      queueMicrotask(() => this.onopen?.());
    }
  });
  return clients;
}

export class ClientSocket {
  onopen?: () => void;
  onmessage?: (frame: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  readonly abort = new AbortController();
  readonly sent: Subscription[] = [];
  constructor(readonly url: string, readonly receive: (message: Subscription, client: ClientSocket) => void) {}
  send(raw: string) {
    const message = JSON.parse(raw) as Subscription;
    this.sent.push(message);
    this.receive(message, this);
  }
  close() { this.disconnect(1000); }
  disconnect(code = 1006) {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    this.onclose?.({ code });
  }
  ready() { this.onmessage?.({ data: JSON.stringify({ type: 'ready', connectionId: 'socket-1' }) }); }
  batch(data: unknown) { this.onmessage?.({ data: JSON.stringify({ type: 'batch', data }) }); }
}
