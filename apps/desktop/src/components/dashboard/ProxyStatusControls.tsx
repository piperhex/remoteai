import { Popconfirm, Switch, Tooltip } from "antd";
import { Settings } from "lucide-react";
import type { Translate } from "../../i18n";
import type { useProviderManager } from "../../hooks/useProviderManager";
import styles from "./ProxyStatusControls.module.less";

type ProviderManager = ReturnType<typeof useProviderManager>;

interface ProxyStatusControlsProps {
  controlsBusy: boolean;
  manager: ProviderManager;
  onOpenSettings: () => void;
  startDisabledReason?: string;
  t: Translate;
}

export function ProxyStatusControls(options: ProxyStatusControlsProps) {
  const {
    controlsBusy,
    manager,
    onOpenSettings,
    startDisabledReason,
    t,
  } = options;
  const running = Boolean(manager.localProxy?.running);
  const toggleDisabled = controlsBusy || (!running && Boolean(startDisabledReason));

  const statusSwitch = (
    <span className={`${styles.status}${running ? ` ${styles.running}` : ""}`}
      title={t(running ? "providers.proxy.stop" : "providers.proxy.start")}>
      <Tooltip title={t("providers.proxy.settings")}>
        <button type="button" className={styles.settings}
          aria-label={t("providers.proxy.settings")} aria-haspopup="dialog"
          onClick={(event) => { event.stopPropagation(); onOpenSettings(); }}>
          <Settings size={14} aria-hidden="true" />
        </button>
      </Tooltip>
      <span className={styles.label}>
        <span>{t(running ? "providers.proxy.localRunning" : "providers.proxy.stopped")}</span>
        <span aria-hidden="true">{t(running ? "providers.proxy.stopped" : "providers.proxy.localRunning")}</span>
      </span>
      <Switch className={styles.toggle} size="small" checked={running}
        loading={manager.proxyBusy} disabled={toggleDisabled}
        aria-label={t(running ? "providers.proxy.stop" : "providers.proxy.start")}
        onChange={(checked) => {
          if (!toggleDisabled && !checked && running) void manager.stopProxy();
        }} />
    </span>
  );
  const disabledReason = running ? undefined : startDisabledReason;
  return disabledReason ? (
    <Tooltip title={disabledReason}>{statusSwitch}</Tooltip>
  ) : running ? statusSwitch : (
    <Popconfirm title={t("providers.proxy.startConfirmTitle")}
      description={<span className="proxy-start-confirm-description">{t("providers.proxy.description")}</span>}
      okText={t("providers.proxy.start")} cancelText={t("providers.proxy.cancel")}
      disabled={controlsBusy} onConfirm={() => { if (!toggleDisabled) void manager.startProxy(); }}>
      {statusSwitch}
    </Popconfirm>
  );
}
