import type { RpcRequest, RpcResponse } from '../../../../shared/remote-chat/protocol';
import { TOOL_EVENT, TOOL_UNWATCH, TOOL_WATCH } from '../../../../shared/remote-chat/toolUpdates';
import { DESKTOP_OPERATION } from '../../../../shared/remote-desktop/protocol';
import { desktopControl, newCandidates, type DesktopRead } from './watchProtocol';

type Body = Record<string, unknown>;
type Payload = { data: unknown } | { unavailable: true };
export type SendDesktopUpdate = (event: {
  method: typeof TOOL_EVENT; params: { watchId: string } & Payload;
}) => Promise<void>;

const MAX_WATCHES = 16;
// Viewer connection and probe attempts expire after 25s. Release abandoned subscriptions independently.
const ICE_LIFETIME_MS = 30_000;

interface Source {
  read: DesktopRead;
  subscribers: Map<string, string | undefined>;
  seen: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
}

/** Per authenticated link, also usable on an unattended Node host. One native queue reader per path. */
export class DesktopUpdateHost {
  private readonly watches = new Map<string, Source>();
  private readonly sources = new Map<string, Source>();
  private pending = 0;
  private closed = false;

  constructor(private readonly read: (body: Body) => Promise<unknown>, private readonly send: SendDesktopUpdate) {}

  get size() { return this.watches.size; }
  owns = (watchId: string) => this.watches.has(watchId);

  handle(request: RpcRequest): RpcResponse | undefined {
    if (request.method !== 'request') return;
    const body = request.body as Body | undefined;
    if (body?.operation === DESKTOP_OPERATION && (body.action === 'close' || body.action === 'open')) {
      for (const [key, source] of this.sources) {
        if (typeof body.id === 'string' && source.read.body.id === body.id) this.stop(key, source);
      }
    }
    if (body?.operation !== TOOL_WATCH && body?.operation !== TOOL_UNWATCH) return;
    const response = (watching: boolean): RpcResponse => ({ kind: 'response', id: request.id, data: { watching } });
    const control = desktopControl(request, this.owns);
    if (!control || this.closed) return response(false);
    const { watchId, read } = control;
    const existing = this.watches.get(watchId);
    if (!read) {
      if (existing) {
        this.watches.delete(watchId);
        existing.subscribers.delete(watchId);
        if (!existing.subscribers.size) this.stop(JSON.stringify(existing.read.body), existing);
      }
      return response(false);
    }
    const key = JSON.stringify(read.body);
    const current = this.sources.get(key);
    if (existing) return response(existing === current);
    if (this.size >= MAX_WATCHES || (!current && this.pending >= MAX_WATCHES)) return response(false);
    const source: Source = current ?? { read, subscribers: new Map(), seen: new Set() };
    source.subscribers.set(watchId, undefined);
    this.watches.set(watchId, source);
    if (!current) {
      this.sources.set(key, source);
      if (read.body.action === 'signal') {
        source.deadline = setTimeout(() => this.stop(key, source), ICE_LIFETIME_MS);
      }
      void this.sample(key, source);
    }
    return response(true);
  }

  private stop(key: string, source: Source) {
    if (this.sources.get(key) !== source) return;
    this.sources.delete(key);
    clearTimeout(source.timer);
    clearTimeout(source.deadline);
    for (const id of source.subscribers.keys()) this.watches.delete(id);
    source.subscribers.clear();
  }

  private async sample(key: string, source: Source) {
    if (this.sources.get(key) !== source) return;
    const { body, delay } = source.read;
    if (this.pending >= MAX_WATCHES) {
      source.timer = setTimeout(() => void this.sample(key, source), delay);
      return;
    }
    this.pending++;
    try {
      const result = await this.read(body);
      if (this.sources.get(key) !== source) return;
      const ice = body.action === 'signal';
      const candidates = ice ? newCandidates(result, source.seen) : undefined;
      if (!candidates || candidates.length) {
        const data = candidates ? { candidates } : result ?? null;
        const signature = JSON.stringify(data);
        await Promise.all([...source.subscribers].map(async ([watchId, previous]) => {
          if (previous === signature || this.watches.get(watchId) !== source) return;
          source.subscribers.set(watchId, signature);
          await this.send({ method: TOOL_EVENT, params: { watchId, data } });
        }));
      }
    } catch {
      const failed = [...source.subscribers.keys()];
      this.stop(key, source);
      await Promise.allSettled(failed.map(watchId =>
        this.send({ method: TOOL_EVENT, params: { watchId, unavailable: true } })));
      return;
    } finally { this.pending--; }
    if (this.sources.get(key) === source) source.timer = setTimeout(() => void this.sample(key, source), delay);
  }

  close() {
    this.closed = true;
    for (const [key, source] of this.sources) this.stop(key, source);
  }
}
