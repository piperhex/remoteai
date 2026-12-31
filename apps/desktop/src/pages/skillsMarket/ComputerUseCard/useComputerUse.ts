import { useCallback, useEffect, useRef, useState } from "react";
import type { ComputerUseProgress } from "../../../../../../shared/conversation/computerUseSetup";
import { computerUseAction, computerUseStatus, requestComputerUsePermission,
  type ComputerUseAction, type ComputerUsePermission, type ComputerUseStatus }
  from "../../../api/computerUse";

import { watchLocalGuiTool } from "../../../api/guiToolUpdates";

export function useComputerUse(homeId: string, active: boolean) {
  const [status, setStatus] = useState<ComputerUseStatus | null>(null);
  const [error, setError] = useState("");
  const [administratorError, setAdministratorError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ComputerUseProgress>();
  const loading = useRef(false);
  const pendingRefresh = useRef<(() => void) | null>(null);
  const changing = useRef(false);
  const revision = useRef(0);
  const actionError = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const refresh = useCallback(async (pushed?: ComputerUseStatus) => {
    if (loading.current || changing.current) return;
    loading.current = true;
    const started = revision.current;
    try {
      const result = pushed ?? await computerUseStatus(homeId);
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
    const accept = (next?: ComputerUseStatus) => {
      if (loading.current) pendingRefresh.current = () => void refresh(next);
      else void refresh(next);
    };
    const stop = watchLocalGuiTool<ComputerUseStatus>({ operation: "computerUseStatus", homeId }, accept, () => accept());
    return () => {
      stop();
      pendingRefresh.current = null;
      revision.current += 1;
    };
  }, [active, refresh, homeId]);

  const perform = async (operation: () => Promise<ComputerUseStatus>, administrator = false) => {
    if (changing.current) return false;
    changing.current = true;
    revision.current += 1;
    actionError.current = false;
    setBusy(true);
    setError("");
    if (administrator) setAdministratorError("");
    try {
      const result = await operation();
      if (mounted.current) setStatus(result);
      return true;
    } catch (caught) {
      actionError.current = !administrator;
      if (mounted.current) {
        if (administrator) setAdministratorError(String(caught));
        else setError(String(caught));
      }
      return false;
    } finally {
      changing.current = false;
      if (mounted.current) {
        setBusy(false);
        setProgress(undefined);
      }
    }
  };
  const run = async (action: ComputerUseAction) => {
    const administrator = ["enableAdministrator", "grantAdministrator", "revokeAdministrator"].includes(action);
    const succeeded = await perform(() => {
      if (action !== "install" && action !== "enable") return computerUseAction(homeId, action);
      // A hidden panel pauses polling, but the same install keeps running.
      let pending = true;
      setProgress({ phase: "preparing" });
      return computerUseAction(homeId, action, update => {
        if (mounted.current && pending) setProgress(update);
      }).finally(() => { pending = false; });
    }, administrator);
    // A declined prompt updates the attempted state; refresh so the explicit retry stays available.
    if (!succeeded && (action === "enableAdministrator" || action === "grantAdministrator")) await refresh();
    return succeeded;
  };
  const requestPermission = (permission: ComputerUsePermission) => perform(async () => {
    await requestComputerUsePermission(permission);
    return computerUseStatus(homeId);
  });
  return { status, error, administratorError, busy, progress, refresh, run, requestPermission };
}
