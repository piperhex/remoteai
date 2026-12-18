import { useCallback, useEffect, useRef, useState } from "react";
import { remoteErrorText } from "../../../../../shared/localization/errors";
import { loadProxySessionRequests } from "../../api/backend";
import type { Translate } from "../../i18n";
import type { ProxySession, ProxySessionRequest } from "../../types";

const REFRESH_INTERVAL_MS = 2_000;

export function useRequestDetails(session: ProxySession, t: Translate) {
  const sessionId = session.id;
  const revision = session.activeRequests ? "live" : `${session.requestCount}/${session.lastSeenAt}`;
  const loaded = useRef<string | null>(null);
  const [requestDetails, setRequestDetails] = useState<ProxySessionRequest[]>([]);
  const [detailsLoading, setDetailsLoading] = useState(true);
  const [detailsError, setDetailsError] = useState("");
  const refreshingRef = useRef(false);
  const refresh = useCallback(async (showLoading = false) => {
    if (refreshingRef.current || (!showLoading && revision !== "live" && revision === loaded.current)) return;
    refreshingRef.current = true;
    if (showLoading) setDetailsLoading(true);
    try {
      setRequestDetails(await loadProxySessionRequests(sessionId, "summary"));
      loaded.current = revision;
      setDetailsError("");
    } catch (cause) {
      loaded.current = null;
      const detail = remoteErrorText(cause instanceof Error ? cause.message : String(cause));
      setDetailsError(`${t("providers.proxy.sessionsRequestDetailsLoadError")}: ${detail}`);
    } finally {
      refreshingRef.current = false;
      setDetailsLoading(false);
    }
  }, [sessionId, revision, t]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);
  return { requestDetails, detailsLoading, detailsError, refresh };
}

/** A keyed body tab follows the table's refreshes while streaming. Only fetch
 * the selected request, and share an in-flight read across consecutive polls. */
export function useRequestBody(sessionId: string, summary: ProxySessionRequest, t: Translate) {
  const [body, setBody] = useState<ProxySessionRequest>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const inFlight = useRef<Promise<ProxySessionRequest[]> | null>(null);
  const id = summary.id;
  const finished = summary.interrupted || summary.responseTimeMs != null;
  const revision = finished ? id : summary;
  useEffect(() => {
    let active = true;
    async function read() {
      // If the final summary arrived mid-read, get a fresh copy once that read settles.
      if (finished && inFlight.current) await inFlight.current.catch(() => undefined);
      if (!active) return;
      const pending = inFlight.current ??= loadProxySessionRequests(sessionId, { request: id });
      try {
        const result = (await pending).find(item => item.id === id);
        if (!active) return;
        setBody(result);
        setError(result ? "" : t("providers.proxy.sessionsRequestDetailsEmpty"));
      } catch (cause) {
        if (!active) return;
        const detail = remoteErrorText(cause instanceof Error ? cause.message : String(cause));
        setError(`${t("providers.proxy.sessionsRequestDetailsLoadError")}: ${detail}`);
      } finally {
        if (inFlight.current === pending) inFlight.current = null;
      }
    }
    void read();
    return () => { active = false; };
  }, [sessionId, id, revision, finished, t, retry]);
  return { body, error, retry: () => { setError(""); setRetry(value => value + 1); } };
}
