import type { AggregateApi } from "../types";
import { watchLocalGuiTool } from "../api/guiToolUpdates";
import { useEffect, useRef } from "react";

export function useAggregateRuntimeRefresh(options: { active: boolean; refresh: (value?: AggregateApi[]) => Promise<void> }) {
  const refreshRef = useRef(options.refresh);
  const inFlightRef = useRef(false);
  const queued = useRef<AggregateApi[]>();
  refreshRef.current = options.refresh;

  useEffect(() => {
    if (!options.active) return undefined;
    const refresh = async (next?: AggregateApi[]) => {
      if (inFlightRef.current) {
        if (next) queued.current = next;
        return;
      }
      inFlightRef.current = true;
      try {
        await refreshRef.current(next);
      } catch {
        // The next snapshot or manual refresh can recover from a failed read.
      } finally {
        inFlightRef.current = false;
        const latest = queued.current;
        queued.current = undefined;
        if (latest) void refresh(latest);
      }
    };
    const stop = watchLocalGuiTool<AggregateApi[]>({ operation: "aggregateApis" }, refresh, () => void refresh());
    return () => { queued.current = undefined; stop(); };
  }, [options.active]);
}
