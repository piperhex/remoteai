import { useEffect, useRef, useState } from "react";
import { loadProxySessionHeaders } from "../../api/backend";
import type { ProxySessionHeaders, ProxySessionRequest } from "../../types";

/** Mounted only for the selected request's Headers tab. Polls carry a revision, never the credentials. */
export function useRequestHeaders(sessionId: string, request: ProxySessionRequest) {
  const [details, setDetails] = useState<ProxySessionHeaders>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const pending = useRef<Promise<void>>();
  const { id, http } = request;
  const revision = http?.headerRevision;
  useEffect(() => {
    if (revision == null) return;
    let active = true;
    async function read() {
      // Yield even on mount so a discarded render can't start an IPC read. Later revisions
      // queue behind the active request, and only the latest one still has an active effect.
      await pending.current;
      if (!active) return;
      try {
        const result = await loadProxySessionHeaders(sessionId, id);
        if (!active) return;
        setDetails(result);
        setFailed(false);
      } catch {
        if (active) setFailed(true);
      }
    }
    pending.current = read();
    return () => { active = false; };
  }, [sessionId, id, revision, retry]);
  return { details, failed, retry: () => { setFailed(false); setRetry(value => value + 1); } };
}
