import { useCallback, useEffect, useRef, useState } from "react";
import { useViewActive } from "../../../../../shared/RetainedView";
import { remoteErrorText } from "../../../../../shared/localization/errors";
import { loadProxySessionRequests } from "../../api/backend";
import type { Translate } from "../../i18n";
import type { ProxySession, ProxySessionRequest } from "../../types";
import { useSessionRows } from "./useSessionRows";

export function useRequestDetails(session: ProxySession, t: Translate) {
  const sessionId = session.id;
  const revision = session.activeRequests ? undefined : `${session.requestCount}/${session.lastSeenAt}`;
  const read = useCallback(() => loadProxySessionRequests(sessionId, "summary"), [sessionId]);
  return useSessionRows(read, t("providers.proxy.sessionsRequestDetailsLoadError"), revision, sessionId);
}

/** A keyed body tab follows the table's refreshes while streaming. Only fetch
 * the selected request, and share an in-flight read across consecutive snapshots. */
export function useRequestBody(sessionId: string, summary: ProxySessionRequest, t: Translate) {
  const visible = useViewActive();
  const [body, setBody] = useState<ProxySessionRequest>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const inFlight = useRef<Promise<ProxySessionRequest[]> | null>(null);
  const id = summary.id;
  const finished = summary.interrupted || summary.responseTimeMs != null;
  const revision = finished ? id : summary;
  const loaded = useRef<typeof revision>();
  useEffect(() => {
    if (!visible || loaded.current === revision) return;
    let active = true;
    async function read() {
      // If the final summary arrived mid-read, get a fresh copy once that read settles.
      if (finished && inFlight.current) await inFlight.current.catch(() => undefined);
      if (!active) return;
      const pending = inFlight.current ??= loadProxySessionRequests(sessionId, { request: id });
      try {
        const result = (await pending).find(item => item.id === id);
        if (!active) return;
        if (result) loaded.current = revision;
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
  }, [visible, sessionId, id, revision, finished, t, retry]);
  return { body, error, retry: () => { setError(""); setRetry(value => value + 1); } };
}
