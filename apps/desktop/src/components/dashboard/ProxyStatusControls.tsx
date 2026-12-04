import { Popconfirm, Switch, Tooltip } from "antd";
import { Settings } from "lucide-react";
import type { Translate } from "../../i18n";
import type { useProviderManager } from "../../hooks/useProviderManager";
import "./ProxySettingsButton.css";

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
    <span className="window-titlebar-proxy-status"
      title={t(running ? "providers.proxy.stop" : "providers.proxy.start")}>
      <Tooltip title={t("providers.proxy.settings")}>
        <button type="button" className="window-titlebar-proxy-settings"
          aria-label={t("providers.proxy.settings")} aria-haspopup="dialog"
          onClick={(event) => { event.stopPropagation(); onOpenSettings(); }}>
          <Settings size={14} aria-hidden="true" />
        </button>
      </Tooltip>
      <span>{t(running ? "providers.proxy.localRunning" : "providers.proxy.stopped")}</span>
      <Switch className="window-titlebar-proxy-switch" size="small" checked={running}
        loading={manager.proxyBusy} disabled={toggleDisabled}
        aria-label={t(running ? "providers.proxy.stop" : "providers.proxy.start")}
        onChange={(checked) => {
          if (!toggleDisabled && !checked && running) void manager.stopProxy();
        }} />
    </span>
  );
  const disabledReason = running ? undefined : startDisabledReason;
  const statusControl = disabledReason ? (
    <Tooltip title={disabledReason}>
      <span className="window-titlebar-proxy-status-wrap">{statusSwitch}</span>
    </Tooltip>
  ) : running ? statusSwitch : (
    <Popconfirm title={t("providers.proxy.startConfirmTitle")}
      description={<span className="proxy-start-confirm-description">{t("providers.proxy.description")}</span>}
      okText={t("providers.proxy.start")} cancelText={t("providers.proxy.cancel")}
      disabled={controlsBusy} onConfirm={() => { if (!toggleDisabled) void manager.startProxy(); }}>
      {statusSwitch}
    </Popconfirm>
  );

  return (
    <div className={`window-titlebar-proxy${running ? " is-running" : ""}`}>
      {statusControl}
    </div>
  );
}
