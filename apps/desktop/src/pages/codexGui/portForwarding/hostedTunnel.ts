import type { ForwardingClient } from '../../../../../../shared/port-mapping/service';
import type { MappingTunnel, MappingTunnelOptions } from '../../../../../../shared/port-mapping/types';
import { openMappingSocket, type MappingSocket } from '../../../../../../shared/port-mapping/socket';
import { decodeBase64, encodeBase64 } from '../../../remoteChat/hostedBytes';
import { hostedListenerRequest as local } from './hostedListener';

/** TCP sockets live on the client; bounded encrypted stream records only pass through the view. */
export class HostedMappingTunnel implements MappingTunnel {
  private readonly abort = new AbortController();
  private readonly bridges = new Set<() => void>();
  private starting?: Promise<string>;
  private stopping?: Promise<void>;
  private listener?: string;
  constructor(private readonly client: ForwardingClient, private readonly options: MappingTunnelOptions) {}

  resolve = (resource: string, url: string) => this.starting ??= this.start(resource, url);
  close = () => {
    this.abort.abort(); for (const close of this.bridges) close();
    return this.stopping ??= this.shutdown();
  };

  private async start(resource: string, url: string) {
    const probe = await openMappingSocket(this.client, resource, url, { signal: this.abort.signal });
    probe.close(); this.abort.signal.throwIfAborted();
    const reply = await local({ type: 'listen', port: this.options.localPort });
    if (reply.type !== 'listener') throw new Error('INVALID_RECORD');
    this.listener = reply.id;
    if (!this.abort.signal.aborted) void this.accept({ scope: reply.id, resource, url });
    this.abort.signal.throwIfAborted();
    return `http://127.0.0.1:${reply.port}`;
  }

  private async accept(target: { scope: string; resource: string; url: string }) {
    try {
      while (!this.abort.signal.aborted) {
        const reply = await local({ type: 'accept', scope: target.scope });
        if (reply.type === 'done') continue;
        if (reply.type !== 'socket') throw new Error('INVALID_RECORD');
        const release = await this.options.bridgeBudget.acquire(this.abort.signal);
        if (!release || this.abort.signal.aborted) {
          release?.(); await local({ type: 'close', scope: target.scope, id: reply.id }); return;
        }
        void this.bridge(target, reply.id).finally(release);
      }
    } catch { if (!this.abort.signal.aborted) this.options.onClosed(); }
  }

  private async bridge(target: { scope: string; resource: string; url: string }, id: string) {
    const abort = new AbortController();
    let remote: MappingSocket | undefined;
    const close = () => {
      if (abort.signal.aborted) return;
      abort.abort(); remote?.close();
      void local({ type: 'close', scope: target.scope, id }).catch(() => {
        // Closing the listener also revokes all accepted sockets.
      });
    };
    this.bridges.add(close);
    try {
      remote = await openMappingSocket(this.client, target.resource, target.url, { signal: abort.signal });
      if (abort.signal.aborted) { remote.close(); return; }
      await Promise.race([upload({ scope: target.scope, id }, remote, abort.signal),
        download({ scope: target.scope, id }, remote)]);
    } catch { /* Closing both ends exposes failures to the client application immediately. */ }
    finally { close(); this.bridges.delete(close); }
  }

  private async shutdown() {
    await this.starting?.catch(() => undefined);
    if (this.listener) await local({ type: 'stop', scope: this.listener });
  }
}

async function upload(socket: { scope: string; id: string }, remote: MappingSocket, signal: AbortSignal) {
  while (!signal.aborted) {
    const result = await local({ type: 'read', ...socket });
    if (signal.aborted) return;
    if (result.type !== 'data') throw new Error('INVALID_RECORD');
    if (result.data) await remote.write(new Uint8Array(decodeBase64(result.data)));
    if (!result.eof) continue;
    if (!remote.end) throw new Error('PATH_UNAVAILABLE');
    await remote.end();
    // Upload EOF must not discard the remote response; download() owns final completion.
    await new Promise<void>(resolve => {
      if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return;
  }
}

async function download(socket: { scope: string; id: string }, remote: MappingSocket) {
  for (;;) {
    const result = await remote.read();
    if (result.data.length) await local({ type: 'write', ...socket, data: encodeBase64(result.data) });
    if (result.eof) return;
  }
}
