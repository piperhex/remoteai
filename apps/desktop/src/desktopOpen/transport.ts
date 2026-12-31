import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';

export type DesktopOpenRequest =
  | { kind: 'website'; url: string }
  | { kind: 'html'; url: string }
  | { kind: 'pdf'; url: string }
  | { kind: 'document'; id: string; name: string };

export interface DesktopOpenHost {
  listen(wake: () => void): Promise<() => void>;
  take(): Promise<DesktopOpenRequest | null>;
  read(id: string): Promise<ArrayBuffer>;
  isDefault(): Promise<boolean>;
  requestDefault(): Promise<void>;
}

export const desktopOpenHost: DesktopOpenHost = {
  listen: wake => listen('desktop-open', wake),
  take: () => invoke('take_desktop_open'),
  async read(id) {
    const bytes = await invoke<ArrayBuffer | number[]>('read_desktop_open_file', { id });
    // Tauri's postMessage fallback serializes binary responses as an array.
    return Array.isArray(bytes) ? new Uint8Array(bytes).buffer : bytes;
  },
  isDefault: () => invoke('is_default_browser'),
  requestDefault: () => invoke('request_default_browser'),
};

type Deliver = (request: DesktopOpenRequest, signal: AbortSignal) => Promise<void>;

/** Subscribe first, then consume the startup queue. Coalesce wakeups, including during the last empty read. */
export function subscribeToOpens(host: DesktopOpenHost, deliver: Deliver, failed: (error: unknown) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let busy = false;
  let pending = false;
  const drain = async () => {
    if (signal.aborted) return;
    if (busy) { pending = true; return; }
    busy = true;
    try {
      do {
        pending = false;
        try {
          const next = await host.take();
          if (signal.aborted) break;
          if (!next) continue;
          pending = true;
          await deliver(next, signal);
        }
        catch (error) { if (!signal.aborted) failed(error); }
      } while (pending && !signal.aborted);
    } finally { busy = false; }
  };
  const subscription = host.listen(() => void drain()).then(stop => {
    if (!signal.aborted) void drain();
    return stop;
  }).catch(() => {
    // The startup request is still available if event subscription failed.
    if (!signal.aborted) void drain();
    return undefined;
  });
  return () => {
    controller.abort();
    void subscription.then(stop => stop?.());
  };
}
