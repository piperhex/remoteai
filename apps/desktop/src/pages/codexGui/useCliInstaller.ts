import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../../api/backend";
import { subscribeGuiEvent } from "../../../../../shared/conversation/webEvents";
import type { GuiController } from "./controller";
import { cliPolicyError } from "../../../../../shared/cli/installerState";
import type { CliInstallerState, CliRelease, CliSnapshot, CliUpdatePolicy, CliVersionPage }
  from "../../../../../shared/cli/installerState";

type Controller = Pick<GuiController, "report" | "clearError" | "connect">;
const versions = (page: number) => invoke<CliVersionPage>("codex_gui_cli_versions", { page });
const automatic = (policy?: CliUpdatePolicy) => !policy || policy.mode === "automatic";

function useInstallerEvent<T>(active: boolean, name: string, receive: (value: T) => void, controller: Controller) {
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const subscription = subscribeGuiEvent<T>(name, payload => { if (!cancelled) receive(payload); });
    void subscription.catch(controller.report);
    return () => {
      cancelled = true;
      void subscription.then(stop => stop(), () => {});
    };
  }, [active, name, receive, controller]);
}

export function useCliInstaller(active: boolean, controller: Controller, autoUpdate = false) {
  const [snapshot, setSnapshot] = useState<CliSnapshot>({ version: null, release: null });
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [targetVersion, setTargetVersion] = useState<string>();
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<CliInstallerState["progress"]>(null);
  const [checked, setChecked] = useState(false);
  const started = useRef(false);
  const busy = useRef(false);
  const checkingRef = useRef(false);
  const checkAgain = useRef(false);
  const mounted = useRef(true);
  const snapshotRef = useRef(snapshot);
  const revision = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const receive = useCallback((next: CliSnapshot) => {
    revision.current += 1;
    snapshotRef.current = next;
    setSnapshot(next);
  }, []);
  useInstallerEvent<CliInstallerState["progress"]>(active, "codex-gui-download", setProgress, controller);
  useInstallerEvent(active, "codex-gui-cli-state", receive, controller);

  const prepare = useCallback(async () => {
    try {
      const prepared = await invoke<CliRelease>("codex_gui_cli_prepare");
      const latest = snapshotRef.current;
      if (mounted.current && automatic(latest.policy) && latest.release?.version === prepared.version) {
        receive({ ...latest, release: prepared });
      }
    } catch {
      // Background failures stay quiet; the next scheduled check or manual update retries.
    }
  }, [receive]);

  const checkVersion = useCallback(async (silent: boolean) => {
    if (checkingRef.current) { checkAgain.current = true; return; }
    checkingRef.current = true;
    setChecking(true);
    try {
      do {
        checkAgain.current = false;
        const { policy, version } = snapshotRef.current;
        if (policy?.mode === "pinned" || (silent && !automatic(policy))) return;
        const before = revision.current;
        const next = await invoke<CliRelease>(autoUpdate ? "codex_gui_cli_check" : "codex_gui_cli_release");
        if (!mounted.current) return;
        if (before !== revision.current) continue;
        receive({ ...snapshotRef.current, release: next });
        if (autoUpdate && automatic(policy) && next.size > 0 && next.version !== version && !next.ready) void prepare();
      } while (checkAgain.current);
    } catch (reason) { if (!silent && mounted.current) controller.report(reason); }
    finally { checkingRef.current = false; if (mounted.current) setChecking(false); }
  }, [autoUpdate, controller, prepare, receive]);
  const check = useCallback(() => checkVersion(false), [checkVersion]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    queueMicrotask(async () => {
      if (cancelled) return;
      const firstEntry = !started.current;
      try {
        const before = revision.current;
        const installed = await invoke<CliSnapshot>("codex_gui_cli_status");
        if (!mounted.current || cancelled) return;
        started.current = true;
        if (before === revision.current) receive(installed);
        setChecked(true);
        // Read this host's persisted policy before issuing any automatic network request.
        if (autoUpdate && automatic(snapshotRef.current.policy)) void checkVersion(true);
        if (snapshotRef.current.version && firstEntry) await controller.connect({ reuseExisting: true });
        else if (!snapshotRef.current.version && !autoUpdate) await check();
      } catch (reason) { if (!cancelled) { setChecked(true); controller.report(reason); } }
    });
    return () => { cancelled = true; };
  }, [active, autoUpdate, check, checkVersion, controller, receive]);

  const install = async () => {
    const { release, policy } = snapshotRef.current;
    if (!release || busy.current || policy?.mode === "pinned") return;
    busy.current = true;
    setInstalling(true); setProgress(null); setError("");
    controller.clearError();
    try {
      const installed = await invoke<Pick<CliSnapshot, "version" | "policy">>("codex_gui_cli_install",
        { version: release.version });
      if (!mounted.current || snapshotRef.current.policy?.mode === "pinned") return;
      const latest = snapshotRef.current;
      const next = installed.version && latest.release?.version === release.version
        ? { ...release, version: installed.version, ready: false } : latest.release;
      receive({ ...latest, ...installed, release: next });
      await controller.connect();
    } catch (reason) { if (mounted.current) controller.report(reason); }
    finally { busy.current = false; if (mounted.current) setInstalling(false); }
  };
  const onImported = async (next: CliSnapshot) => {
    receive(next);
    controller.clearError();
    if (next.version) await controller.connect({ reuseExisting: true });
  };

  const setPolicy = async (policy: CliUpdatePolicy) => {
    if (!snapshotRef.current.policy || busy.current) return false;
    busy.current = true;
    const firstInstall = !snapshotRef.current.version;
    setSavingPolicy(true); setError("");
    if (policy.mode === "pinned") { setInstalling(true); setProgress(null); setTargetVersion(policy.version); }
    try {
      const next = await invoke<CliSnapshot>("codex_gui_cli_set_policy", { policy });
      if (!mounted.current) return false;
      receive(next);
      if (firstInstall && next.version) await controller.connect({ reuseExisting: true });
      return true;
    } catch (reason) {
      if (mounted.current) setError(cliPolicyError(reason));
      return false;
    } finally {
      busy.current = false;
      if (mounted.current) { setSavingPolicy(false); setInstalling(false); setTargetVersion(undefined); }
    }
  };
  return { ...snapshot, checking, installing, progress, checked, check, install, onImported,
    setPolicy, versions, savingPolicy, targetVersion, error };
}
