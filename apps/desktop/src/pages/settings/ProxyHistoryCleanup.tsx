import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Alert, Button, Checkbox, Modal, Spin, theme } from "antd";
import { ArrowLeft, Database, RefreshCw, Trash2 } from "lucide-react";
import { guiLocale, uiText } from "../../../../../shared/localization/uiText";
import { invoke, isHostedWebApp } from "../../../../../shared/platform/localBackend";
import { formatRelayBytes } from "../../../../../shared/remote-chat/relayUsage";
import type { Translate } from "../../i18n";
import styles from "./proxyHistoryCleanup.module.less";

interface Scan {
  scanId: string;
  bytes: number;
  visible: number;
  hidden: number;
  active: number;
}

interface Outcome {
  cleaned: number;
  skipped: number;
  failed: number;
  freedBytes: number;
  maintenanceFailed: boolean;
  attachmentsPending: boolean;
}

function errorKey(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message === "client.cleanup.busy" || message === "client.cleanup.expired"
    ? message : "client.cleanup.unavailable";
}

function Result({ result, t }: { result: Outcome & { permanent: boolean }; t: Translate }) {
  const partial = result.skipped > 0 || result.failed > 0;
  return <Alert type={partial || result.maintenanceFailed ? "warning" : "success"} showIcon
    message={t(result.permanent ? "providers.proxy.historyCleanupDeleted" : "providers.proxy.historyCleanupCleared", {
      count: result.cleaned, size: formatRelayBytes(result.freedBytes, guiLocale()),
    })}
    description={(partial || result.maintenanceFailed || result.attachmentsPending) && <>
      {partial && <div>{t("providers.proxy.historyCleanupPartial", { skipped: result.skipped, failed: result.failed })}</div>}
      {result.attachmentsPending && <div>{t("providers.proxy.historyCleanupPending")}</div>}
      {result.maintenanceFailed && <div>{t("providers.proxy.historyCleanupMaintenance")}</div>}
    </>} />;
}

export function ProxyHistoryCleanup({ t, onBackToProxy }: { t: Translate; onBackToProxy?: () => void }) {
  const { token } = theme.useToken();
  const [scan, setScan] = useState<Scan>();
  const [phase, setPhase] = useState<"scan" | "clean" | "idle">("scan");
  const [error, setError] = useState<ReturnType<typeof errorKey>>();
  const [result, setResult] = useState<Outcome & { permanent: boolean }>();
  const [confirming, setConfirming] = useState(false);
  const [permanent, setPermanent] = useState(false);
  const running = useRef(false);
  const section = useRef<HTMLElement>(null);
  const direct = !!onBackToProxy;
  const busy = phase !== "idle";

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setPhase("scan");
    setScan(undefined);
    setError(undefined);
    try {
      setScan(await invoke<Scan>("scan_proxy_history_cleanup"));
    } catch (cause) {
      setError(errorKey(cause));
    } finally {
      running.current = false;
      setPhase("idle");
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!direct || !section.current) return;
    const panel = section.current;
    panel.focus({ preventScroll: true });
    const reveal = () => {
      if (document.activeElement === panel) panel.scrollIntoView?.({ block: "nearest" });
    };
    reveal();
    // Either scan can finish last. Stop following once the user navigates away.
    const above = panel.previousElementSibling;
    const observer = new ResizeObserver(reveal);
    observer.observe(panel);
    if (above) observer.observe(above);
    const stop = () => observer.disconnect();
    panel.addEventListener("blur", stop, { once: true });
    window.addEventListener("wheel", stop, { once: true, passive: true });
    return () => {
      stop();
      panel.removeEventListener("blur", stop);
      window.removeEventListener("wheel", stop);
    };
  }, [direct]);
  useEffect(() => {
    if (result && !busy) section.current?.scrollIntoView?.({ block: "nearest" });
  }, [result, busy]);

  const count = scan ? scan.visible + (permanent ? scan.hidden : 0) : 0;
  const clean = async () => {
    if (!scan || !confirming || !count || running.current) return;
    running.current = true;
    setPhase("clean");
    setError(undefined);
    setResult(undefined);
    try {
      const outcome = await invoke<Outcome>("clean_proxy_history", {
        request: { scanId: scan.scanId, permanent },
      });
      setResult({ ...outcome, permanent });
    } catch (cause) {
      setError(errorKey(cause));
      setScan(undefined);
      return;
    } finally {
      setConfirming(false);
      setPermanent(false);
      running.current = false;
      setPhase("idle");
    }
    await refresh();
  };

  const title = t("providers.proxy.historyCleanupTitle");
  const disabled = busy || !scan || scan.visible + scan.hidden === 0;
  return <section ref={section} className={`storage-cleanup ${styles.section}`} tabIndex={-1}
    aria-label={title} style={{
      fontSize: token.fontSize, fontFamily: token.fontFamily,
      "--history-border": token.colorBorderSecondary, "--history-bg": token.colorBgContainer,
      "--history-tint": token.colorPrimaryBg, "--history-accent": token.colorPrimary, "--history-muted": token.colorTextSecondary,
      "--history-ink": token.colorText,
    } as CSSProperties}>
    <div className={styles.card}>
      <header>
        <span className={styles.icon}><Database size="1.55em" aria-hidden /></span>
        <div><strong>{title}</strong><p>{t("providers.proxy.historyCleanupHint")}</p></div>
        <Button type="text" icon={<RefreshCw size="1.15em" />} aria-label={uiText("client.cleanup.rescan")}
          title={uiText("client.cleanup.rescan")} disabled={busy} onClick={() => { setResult(undefined); void refresh(); }} />
      </header>
      {scan && <dl className={styles.stats}>
        <div><dt>{t("providers.proxy.historyCleanupSize")}</dt><dd>{formatRelayBytes(scan.bytes, guiLocale())}</dd></div>
        <div><dt>{t("providers.proxy.historyCleanupVisible")}</dt><dd>{scan.visible}</dd></div>
        <div><dt>{t("providers.proxy.historyCleanupHidden")}</dt><dd>{scan.hidden}</dd></div>
      </dl>}
      <div className={styles.notes} aria-live="polite">
        {phase === "scan" && <p><Spin size="small" /> {uiText("client.cleanup.scanning")}</p>}
        {scan && scan.active > 0 && <p>{t("providers.proxy.historyCleanupActive", { count: scan.active })}</p>}
        {scan && scan.visible === 0 && <p>{t(scan.hidden
          ? "providers.proxy.historyCleanupHiddenOnly" : "providers.proxy.historyCleanupEmpty")}</p>}
        {result && <Result result={result} t={t} />}
        {error && <Alert type="error" showIcon message={uiText(error)} />}
      </div>
      <footer>
        {onBackToProxy && <Button type="link" icon={<ArrowLeft size="1.1em" />}
          disabled={phase === "clean"} onClick={onBackToProxy}>{t("providers.proxy.historyCleanupReturn")}</Button>}
        <Button danger icon={<Trash2 size="1.1em" />} disabled={disabled}
          onClick={() => { setPermanent(false); setConfirming(true); }}>{t("providers.proxy.historyCleanupAction")}</Button>
      </footer>
    </div>
    <Modal title={t("providers.proxy.historyCleanupAsk")} width={400} open={confirming}
      okButtonProps={{ danger: true, disabled: !count || busy }} cancelButtonProps={{ disabled: busy }}
      confirmLoading={phase === "clean"} closable={!busy} keyboard={!busy} maskClosable={!busy}
      cancelText={uiText("client.cleanup.cancel")} onCancel={() => { if (!busy) setConfirming(false); }}
      okText={phase === "clean" ? uiText("client.cleanup.cleaning") : t(permanent
        ? "providers.proxy.historyCleanupPermanent" : "providers.proxy.historyCleanupClear")}
      onOk={() => void clean()}>
      <div className={styles.confirm}>
        <Checkbox checked={permanent} disabled={busy} onChange={event => setPermanent(event.target.checked)}>
          {t("providers.proxy.historyCleanupPermanent")}
        </Checkbox>
        <Alert type={permanent ? "error" : "warning"} showIcon message={count
          ? t(permanent ? "providers.proxy.historyCleanupFull" : "providers.proxy.historyCleanupDefault", { count })
          : t("providers.proxy.historyCleanupHiddenOnly")} />
        <p>{uiText(isHostedWebApp ? "client.cleanup.scope.host" : "client.cleanup.scope.computer")}
          {" · "}{t("providers.proxy.historyCleanupScope")}</p>
      </div>
    </Modal>
  </section>;
}
