type Frame<T> = { data: T } | { unavailable: true };

/** Bound a slow viewer to one in-flight message and one latest snapshot.
 * Never use this for incremental output, which must be delivered in order. */
export function observeLatest<T>(
  watch: (receive: (data: T) => void, unavailable: () => void) => (() => void) | undefined,
  send: (params: Frame<T>) => Promise<void>, stop: () => void, finished?: (data: T) => boolean,
) {
  let stopped = false;
  let sending = false;
  let next: Frame<T> | undefined;
  const flush = async () => {
    if (sending || stopped) return;
    sending = true;
    try {
      while (next && !stopped) {
        const frame = next;
        next = undefined;
        await send(frame);
        if ('unavailable' in frame || finished?.(frame.data)) { stop(); return; }
      }
    } catch { stop(); }
    finally { sending = false; }
  };
  const receive = (data: T) => { next = { data }; void flush(); };
  const unavailable = () => { next = { unavailable: true }; void flush(); };
  let close: (() => void) | undefined;
  try {
    close = watch(receive, unavailable);
    if (!close) unavailable();
  } catch { unavailable(); }
  return () => { stopped = true; next = undefined; close?.(); };
}
