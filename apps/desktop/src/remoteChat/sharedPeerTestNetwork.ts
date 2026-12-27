import { vi } from 'vitest';
import { NativePath, type NativeChannel, type NativePathOptions } from '../../../../shared/remote-chat/nativePath';
import type { BinaryChannel } from '../../../../shared/remote-chat/bulkTransport';

/** Only the network is simulated. Both endpoints run the real transport, key exchange and stream ciphers. */
export function mesh() {
  let online = true;
  const probesOnly = new Set<boolean>();
  const delayPongsUntil = new Map<boolean, number>();
  const text = new Map<string, (frame: string) => void>();
  const bytes = new Map<string, (frame: Uint8Array) => void>();
  const blocked = new Set<boolean>();
  const direct = vi.fn((target: string, frame: Uint8Array) => {
    if (online) queueMicrotask(() => bytes.get(target)?.(frame));
  });
  const connections = new Set<() => void>();
  const open = vi.fn(({ desktop, bulkChannel, secondary = false }: NativePathOptions): NativeChannel => {
    const me = `${desktop}:${secondary}`, target = `${!desktop}:${secondary}`;
    const binary: BinaryChannel = { readyState: 'open', bufferedAmount: 0,
      send: frame => direct(target, frame), onMessage: receive => { bytes.set(me, receive); },
      onLow: () => () => {}, onClose() {}, close: () => { bytes.delete(me); } };
    bulkChannel?.(binary, 'native');
    let readyState = 'open';
    const listeners = new Set<() => void>();
    const close = () => {
      if (readyState === 'closed') return;
      readyState = 'closed';
      connections.delete(close);
      text.delete(me);
      listeners.forEach(callback => callback());
    };
    connections.add(close);
    return { get readyState() { return readyState; }, bufferedAmount: 0, close, renew() {},
      onOpen() {}, onClose: callback => listeners.add(callback), onMessage: receive => { text.set(me, receive); },
      send: frame => {
        if (probesOnly.has(desktop) && JSON.parse(frame)[0] === 'data') return;
        if (Date.now() < (delayPongsUntil.get(desktop) ?? 0) && JSON.parse(frame)[0] === 'pong') return;
        if (online && !blocked.has(secondary)) queueMicrotask(() => text.get(target)?.(frame));
      } };
  });
  return { open, direct, block: (secondary: boolean) => blocked.add(secondary), unblock: () => blocked.clear(),
    online: (value: boolean) => { online = value; },
    delayPongs: (from: 'desktop' | 'mobile', ms: number) => delayPongsUntil.set(from === 'desktop', Date.now() + ms),
    dropData(source: 'both' | 'desktop' | 'mobile') {
      if (source !== 'mobile') probesOnly.add(true);
      if (source !== 'desktop') probesOnly.add(false);
    },
    disconnect: () => { online = false; connections.forEach(close => close()); } };
}

/** Let the next attempt on each endpoint of both lanes hang without a close event. */
export function stallNativePaths(network: ReturnType<typeof mesh>, state: 'connecting' | 'open') {
  const close = vi.fn(async () => {});
  for (const endpoint of ['host-1', 'client-1', 'host-2', 'client-2']) {
    network.open.mockImplementationOnce(options => new NativePath(options, {
      async open(_, receive) {
        if (state === 'open') queueMicrotask(() => receive({ type: 'open' }));
        return endpoint;
      },
      close, send: async () => {},
    }));
  }
  return close;
}
