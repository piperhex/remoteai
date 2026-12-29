import { invoke } from '@tauri-apps/api/core';

/**
 * Session-local reads on the service's inherited worker pipe. No WebView is present.
 * NativeDesktopSession supplies the capture ID and authenticated expiry, never the viewer.
 */
export function watchServiceSession<T>(body: Record<string, unknown>, receive: (data: T) => void,
  unavailable: () => void) {
  const { operation, id, expiresAt, ticket } = body;
  const status = operation === 'remoteDesktopStatus';
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { active = false; clearTimeout(timer); };
  async function sample() {
    if (!active) return;
    try {
      if (typeof id !== 'string' || !id
        || (!status && (operation !== 'remoteDesktopPrivacy' || typeof ticket !== 'string' || !ticket))) {
        throw new Error('Invalid session');
      }
      if (status && expiresAt !== undefined) {
        if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
          throw new Error('Invalid expiry');
        }
        await invoke('remote_desktop_renew', { id, expiresAt });
        if (!active) return;
      }
      const data = await invoke<T & { closed?: boolean; pending?: boolean }>(
        status ? 'remote_desktop_stream_status' : 'remote_desktop_privacy', status ? { id } : { id, ticket });
      if (!active) return;
      receive(data);
      if (active && (status ? !data.closed : data.pending)) {
        timer = setTimeout(() => void sample(), status ? 2000 : 250);
      }
    } catch {
      if (!active) return;
      stop();
      unavailable();
    }
  }
  void sample();
  return stop;
}
