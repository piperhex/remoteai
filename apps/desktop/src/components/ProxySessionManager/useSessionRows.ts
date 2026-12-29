import { useEffect, useRef, useState } from "react";
import { useViewActive } from "../../../../../shared/RetainedView";
import { remoteErrorText } from "../../../../../shared/localization/errors";

import { watchLocalGuiTool } from "../../api/guiToolUpdates";

/** Keep the last visible rows during navigation. Only idle request histories have a stable revision. */
export function useSessionRows<T>(read: () => Promise<T[]>, errorLabel: string, revision?: string, sessionId?: string) {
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
    let version = 0;
    async function update() {
      const start = version;
      try {
        const result = await read();
        if (!current || start !== version) return;
        loaded.current = revision;
        setRows(result);
        setError(null);
      } catch (cause) {
        if (current && start === version) setError(remoteErrorText(cause instanceof Error ? cause.message : String(cause)));
      } finally {
        pending.current = undefined;
        if (current) setRefreshing(false);
      }
    }
    function load(manual = false) {
      if (!current || pending.current || (!manual && revision && loaded.current === revision)) return;
      if (manual) setRefreshing(true);
      loaded.current = undefined;
      pending.current = update();
    }
    refresh.current = () => load(true);
    // Re-entering before a previous read settles must not start a second read or apply stale rows.
    const fallback = () => { void Promise.resolve(pending.current).then(() => load()); };
    const stop = revision ? undefined : watchLocalGuiTool<T[]>(sessionId
      ? { operation: "proxyRequests", sessionId } : { operation: "proxySessions" }, next => {
      if (!current) return;
      version++; loaded.current = undefined;
      setRows(next); setError(null); setRefreshing(false);
    }, fallback);
    if (revision) fallback();
    return () => {
      current = false;
      refresh.current = undefined;
      setRefreshing(false);
      stop?.();
    };
  }, [active, read, revision, sessionId]);

  const loading = refreshing || (rows == null && error == null);
  return {
    rows: rows ?? [], loading, error: error == null ? "" : `${errorLabel}: ${error}`,
    refresh: () => refresh.current?.(),
  };
}
