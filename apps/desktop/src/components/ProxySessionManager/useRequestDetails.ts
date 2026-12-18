import { useCallback, useEffect, useRef, useState } from "react";
import { remoteErrorText } from "../../../../../shared/localization/errors";
import { loadProxySessionRequests } from "../../api/backend";
import type { Translate } from "../../i18n";
import type { ProxySessionRequest } from "../../types";

const REFRESH_INTERVAL_MS = 2_000;

export function useRequestDetails(sessionId: string, t: Translate) {
  const [requestDetails, setRequestDetails] = useState<ProxySessionRequest[]>([]);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState("");
  const refreshingRef = useRef(false);
  const refresh = useCallback(async (showLoading = false) => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    if (showLoading) setDetailsLoading(true);
    try {
      setRequestDetails(await loadProxySessionRequests(sessionId));
      setDetailsError("");
    } catch (cause) {
      const detail = remoteErrorText(cause instanceof Error ? cause.message : String(cause));
      setDetailsError(`${t("providers.proxy.sessionsRequestDetailsLoadError")}: ${detail}`);
    } finally {
      refreshingRef.current = false;
      if (showLoading) setDetailsLoading(false);
    }
  }, [sessionId, t]);
  useEffect(() => {
    void refresh(true);
    const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);
  return { requestDetails, detailsLoading, detailsError, refresh };
}
