import { useCallback, useEffect, useRef, useState } from "react";
import { remoteCommandAction, remoteCommandStatus, type RemoteCommandAction, type RemoteCommandStatus }
  from "../../../api/remoteCommand";

import { watchLocalGuiTool } from "../../../api/guiToolUpdates";

export function useRemoteCommand(homeId: string, active: boolean) {
  const [status, setStatus] = useState<RemoteCommandStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const loading = useRef(false);
  const changing = useRef(false);
  const revision = useRef(0);
  const mounted = useRef(false);
  const actionError = useRef(false);
  const pendingRefresh = useRef<(() => void) | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const refresh = useCallback(async (pushed?: RemoteCommandStatus) => {
    if (loading.current || changing.current) return;
    loading.current = true;
    const started = revision.current;
    try {
      const result = pushed ?? await remoteCommandStatus(homeId);
      if (mounted.current && started === revision.current) {
        setStatus(result);
        if (!actionError.current) setError("");
      }
    } catch (caught) {
      if (mounted.current && started === revision.current && !actionError.current) setError(String(caught));
    } finally {
      loading.current = false;
      const pending = pendingRefresh.current;
      pendingRefresh.current = null;
      pending?.();
    }
  }, [homeId]);

  useEffect(() => {
    if (!active) return;
    const accept = (next?: RemoteCommandStatus) => {
      if (loading.current) pendingRefresh.current = () => void refresh(next);
      else void refresh(next);
    };
    const stop = watchLocalGuiTool<RemoteCommandStatus>({ operation: "remoteCommandStatus", homeId }, accept, () => accept());
    return () => {
      stop();
      pendingRefresh.current = null;
      revision.current += 1;
    };
  }, [active, refresh, homeId]);

  const run = async (action: RemoteCommandAction) => {
    if (changing.current) return;
    changing.current = true;
    revision.current += 1;
    actionError.current = false;
    setBusy(true);
    setError("");
    try {
      const result = await remoteCommandAction(homeId, action);
      if (mounted.current) setStatus(result);
    } catch (caught) {
      actionError.current = true;
      if (mounted.current) setError(String(caught));
    } finally {
      changing.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return { status, error, busy, refresh, run };
}
