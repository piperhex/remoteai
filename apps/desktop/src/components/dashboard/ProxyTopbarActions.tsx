import { useState, type ReactNode } from "react";
import { Button, Popover, Switch, Tooltip } from "antd";
import { Cable, ChevronDown, Settings, Shuffle } from "lucide-react";
import type { Translate } from "../../i18n";
import type { useProviderManager } from "../../hooks/useProviderManager";
import { AutoResetSettingsModal } from "./AutoResetSettingsModal";

interface ProxyTopbarActionsProps {
  manager: ReturnType<typeof useProviderManager>;
  onOpenSessions: () => void;
  showSessionManager?: boolean;
  trailingAction?: ReactNode;
  t: Translate;
}

export function ProxyTopbarActions({
  manager,
  onOpenSessions,
  showSessionManager = true,
  t,
  trailingAction,
}: ProxyTopbarActionsProps) {
  const localProxy = manager.localProxy;
  const [resetSettingsOpen, setResetSettingsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const proxyRunning = Boolean(localProxy?.running);
  return (
    <>
      <Popover trigger={proxyRunning ? "hover" : []} placement="bottom"
        open={proxyRunning && menuOpen && !resetSettingsOpen} onOpenChange={setMenuOpen}
        styles={{ body: { maxWidth: 400 } }}
        mouseEnterDelay={0.08} mouseLeaveDelay={0.12}
        content={(
          <div className="proxy-auto-switch-menu">
            <div className="proxy-auto-switch-menu-item" title={t("providers.proxy.autoSwitchTooltip")}>
              <span>{t("providers.proxy.autoSwitch")}</span>
              <Switch size="small" checked={localProxy?.autoSwitchOnQuotaExhaustion}
                disabled={manager.proxyBusy}
                onChange={(enabled) => void manager.setProxyAutoSwitch(enabled)} />
            </div>
            <Tooltip title={t("table.customPriorityTooltip")} styles={{ root: { maxWidth: 400 } }}>
              <div className="proxy-auto-switch-menu-item">
                <span>{t("table.customPriorityEnabled")}</span>
                <Switch size="small" checked={localProxy?.customAutoSwitchPriorityEnabled}
                  disabled={manager.proxyBusy || !localProxy?.autoSwitchOnQuotaExhaustion}
                  onChange={(enabled) => void manager.setProxyCustomPriority(enabled)} />
              </div>
            </Tooltip>
            <div className="proxy-auto-switch-menu-item" title={t("table.customThresholdTooltip")}>
              <span>{t("table.customThresholdEnabled")}</span>
              <Switch size="small" checked={localProxy?.customAutoSwitchThresholdEnabled}
                disabled={manager.proxyBusy || !localProxy?.autoSwitchOnQuotaExhaustion}
                onChange={(enabled) => void manager.setProxyCustomThreshold(enabled)} />
            </div>
            <div className="proxy-auto-switch-menu-item"
              title={t("providers.proxy.autoDisableUnreachableTooltip")}>
              <span>{t("providers.proxy.autoDisableUnreachable")}</span>
              <Switch size="small" checked={localProxy?.autoDisableUnreachableAccounts}
                disabled={manager.proxyBusy || !localProxy?.autoSwitchOnQuotaExhaustion}
                onChange={(enabled) => void manager.setProxyAutoDisableUnreachable(enabled)} />
            </div>
            <button type="button" className="proxy-auto-switch-menu-item proxy-auto-switch-menu-action"
              onClick={() => { setMenuOpen(false); setResetSettingsOpen(true); }}>
              <span>{t("autoReset.title")}</span>
              <span className="proxy-auto-switch-menu-action-icon"><Settings size={15} /></span>
            </button>
          </div>
        )}>
        <button type="button"
          className={`refresh-all proxy-topbar-action${
            localProxy?.autoSwitchOnQuotaExhaustion ? " active" : ""
          }`}
          disabled={!proxyRunning} aria-label={t("providers.proxy.autoSwitch")}>
          <Shuffle size={14} />
          <span>{t("providers.proxy.autoSwitch")}</span>
          <ChevronDown size={12} />
        </button>
      </Popover>
      {resetSettingsOpen && <AutoResetSettingsModal t={t}
        concurrent={Boolean(localProxy?.concurrentAccountRoutingEnabled)}
        onClose={() => setResetSettingsOpen(false)} />}
      {showSessionManager && <Button size="small" disabled={!proxyRunning} icon={<Cable size={14} />}
        className="refresh-all proxy-topbar-action" onClick={onOpenSessions}>
        {t("providers.proxy.sessions")}
      </Button>}
      {trailingAction && <span className="account-security-actions">
        {trailingAction}
      </span>}
    </>
  );
}
