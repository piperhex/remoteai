import { useEffect, useState } from "react";
import { loadRecentProxySessionLatency } from "../api/backend";
import { EMPTY_PROXY_CONVERSATION_METRICS } from "../utils/proxyConversationMetrics";

import { watchLocalGuiTool } from "../api/guiToolUpdates";

export function useRecentProxyConversationMetrics(enabled = true) {
  const [summary, setSummary] = useState(EMPTY_PROXY_CONVERSATION_METRICS);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const nextSummary = await loadRecentProxySessionLatency();
        if (active) setSummary(nextSummary);
      } catch {
        if (active) setSummary(EMPTY_PROXY_CONVERSATION_METRICS);
      } finally {
        refreshing = false;
      }
    };
    const stop = watchLocalGuiTool<Awaited<ReturnType<typeof loadRecentProxySessionLatency>>>(
      { operation: "recentLatency" }, value => { if (active) setSummary(value); }, () => void refresh());
    return () => {
      active = false;
      stop();
    };
  }, [enabled]);
  return summary;
}
