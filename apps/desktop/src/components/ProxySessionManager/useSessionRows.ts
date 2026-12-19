import { useEffect, useRef, useState } from "react";
import { useViewActive } from "../../../../../shared/RetainedView";
import { remoteErrorText } from "../../../../../shared/localization/errors";

const REFRESH_INTERVAL_MS = 2_000;

/** Keep the last visible rows during navigation. Only idle request histories have a stable revision. */
export function useSessionRows<T>(read: () => Promise<T[]>, errorLabel: string, revision?: string) {
  const active = useViewActive();
  const [rows, setRows] = useState<T[]>();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loaded = useRef<string>();
  const pending = useRef<Promise<void>>();
  const refresh = useRef<() => void>();

  useEffect(() => {
    if (!active) return;
    let current = true;
    async function update() {
      try {
        const result = await read();
        if (!current) return;
        loaded.current = revision;
        setRows(result);
        setError(null);
      } catch (cause) {
        if (current) setError(remoteErrorText(cause instanceof Error ? cause.message : String(cause)));
      } finally {
        pending.current = undefined;
        if (current) setRefreshing(false);
      }
    }
    function poll(manual = false) {
      if (!current || pending.current || (!manual && revision && loaded.current === revision)) return;
      if (manual) setRefreshing(true);
      loaded.current = undefined;
      pending.current = update();
    }
    refresh.current = () => poll(true);
    // Re-entering before a previous read settles must not start a second read or apply stale rows.
    void Promise.resolve(pending.current).then(() => poll());
    const timer = window.setInterval(poll, REFRESH_INTERVAL_MS);
    return () => {
      current = false;
      refresh.current = undefined;
      setRefreshing(false);
      window.clearInterval(timer);
    };
  }, [active, read, revision]);

  const loading = refreshing || (rows == null && error == null);
  return {
    rows: rows ?? [], loading, error: error == null ? "" : `${errorLabel}: ${error}`,
    refresh: () => refresh.current?.(),
  };
}
