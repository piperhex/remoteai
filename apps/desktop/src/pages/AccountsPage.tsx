import type { ReactNode } from "react";
import { LogIn, RefreshCw } from "lucide-react";
import type { Language, Translate } from "../i18n";
import type { AccountDisplayMode } from "../hooks/useAccountDisplayMode";
import type {
  Account, AccountDetailsDraft, LocalProxyStatus, Provider,
  ResetCreditsLoadState,
} from "../types";
import { AccountTable } from "../components/accounts/AccountTable";
import { AddOfficialAccountButton } from "../../../../shared/accounts/AddOfficialAccountButton";
import type { OfficialAccountSource } from "../../../../shared/accounts/source";
import { Alert } from "antd";
import { AntigravityAccountDialogs } from "../../../../shared/accounts/AntigravityAccountActions";
import type { AntigravityManagement } from "../../../../shared/accounts/useAntigravityAccounts";

export function AccountsPage({
  active,
  accounts,
  antigravity,
  accountGroups,
  providers,
  loading,
  busyAccountId,
  localProxy,
  proxyBusy,
  proxySpeedControl,
  resetCredits,
  onAdd,
  onSwitch,
  onDeactivate,
  onCopyAuthJson,
  onRefresh,
  onRefreshAllUsage,
  refreshingAllUsage,
  onDelete,
  onConsumeQuotaMany,
  onDeleteMany,
  onEnableMany,
  onDisableMany,
  onAccountGroupChange,
  onAutoSwitchEnabledChange,
  autoSwitchBusyAccountId,
  onAutoSwitchPriorityChange,
  autoSwitchPriorityBusyAccountId,
  onAutoSwitchThresholdChange,
  autoSwitchThresholdBusyAccountId,
  onGlobalAutoSwitchThresholdChange,
  onSaveNote,
  onLoadAccountDetails,
  onLoadResetCredits,
  onUseResetCredit,
  resetCreditBusyAccountId,
  onOpenaiAuthAccountChange,
  onConcurrentRoutingChange,
  privacyMode,
  privacyModeLoading,
  onPrivacyModeChange,
  hideAccountNotes,
  showUsageNetworkErrors,
  displayMode,
  tokenUsageRefreshSeconds,
  language,
  t,
  onOpenFingerprint,
}: {
  active: boolean;
  accounts: Account[];
  antigravity: AntigravityManagement;
  accountGroups: string[];
  providers: Provider[];
  loading: boolean;
  busyAccountId: string | null;
  localProxy: LocalProxyStatus | null;
  proxyBusy: boolean;
  proxySpeedControl?: ReactNode;
  resetCredits: Record<string, ResetCreditsLoadState>;
  onAdd: (source: OfficialAccountSource) => void;
  onSwitch: (id: string) => void;
  onDeactivate: (id: string) => void;
  onCopyAuthJson: (id: string) => void;
  onRefresh: (id: string) => void;
  onRefreshAllUsage: () => void;
  refreshingAllUsage: boolean;
  onDelete: (id: string) => void;
  onConsumeQuotaMany: (ids: string[]) => Promise<string[]>;
  onDeleteMany: (ids: string[]) => Promise<string[]>;
  onEnableMany: (ids: string[]) => Promise<string[]>;
  onDisableMany: (ids: string[]) => Promise<string[]>;
  onAccountGroupChange: (id: string, group: string) => Promise<boolean>;
  onAutoSwitchEnabledChange: (id: string, enabled: boolean) => void;
  autoSwitchBusyAccountId: string | null;
  onAutoSwitchPriorityChange: (id: string, priority: number) => Promise<boolean>;
  autoSwitchPriorityBusyAccountId: string | null;
  onAutoSwitchThresholdChange: (id: string, threshold: number) => Promise<boolean>;
  autoSwitchThresholdBusyAccountId: string | null;
  onGlobalAutoSwitchThresholdChange: (threshold: number) => Promise<boolean>;
  onSaveNote: (id: string, details: AccountDetailsDraft) => Promise<boolean>;
  onLoadAccountDetails: (id: string) => Promise<Account | null>;
  onLoadResetCredits: (id: string, force?: boolean) => void;
  onUseResetCredit: (id: string) => void;
  resetCreditBusyAccountId: string | null;
  onOpenaiAuthAccountChange: (accountId: string | null) => void;
  onConcurrentRoutingChange: (enabled: boolean, group: string | null) => void;
  privacyMode: boolean;
  privacyModeLoading: boolean;
  onPrivacyModeChange: (enabled: boolean) => void;
  hideAccountNotes: boolean;
  showUsageNetworkErrors: boolean;
  displayMode: AccountDisplayMode;
  tokenUsageRefreshSeconds: number;
  language: Language;
  t: Translate;
  onOpenFingerprint: (account: Account) => void;
}) {
  const hotSwitchEnabled = Boolean(localProxy?.running);
  if (loading || (!accounts.length && !antigravity.accounts.length && antigravity.loading)) {
    return (
      <div className="accounts-page">
        <div className="loading-state"><RefreshCw className="spin" />{t("accounts.loading")}</div>
      </div>
    );
  }
  const error = antigravity.error && <Alert type="error" showIcon message={antigravity.error} />;
  if (!accounts.length && !antigravity.accounts.length) {
    return (
      <div className="accounts-page">
        <div className="empty-state">
          <div><LogIn size={28} /></div><h2>{t("accounts.empty.title")}</h2>
          <p>{t("accounts.empty.description")}</p>
          <AddOfficialAccountButton label={t("accounts.empty.addFirst")} onSelect={onAdd} />
        </div>
        {error}
      </div>
    );
  }
  return (
    <div className={`accounts-page${displayMode === "table" ? " accounts-table-page" : ""}`}>
      {error}
      <AntigravityAccountDialogs manager={antigravity} />
      <AccountTable antigravity={antigravity} active={active} accounts={accounts} accountGroups={accountGroups}
        proxySpeedControl={proxySpeedControl}
        providers={providers} busyAccountId={busyAccountId}
        onSwitch={onSwitch} onDeactivate={onDeactivate}
        onCopyAuthJson={onCopyAuthJson} onRefresh={onRefresh} onDelete={onDelete}
        onRefreshAllUsage={onRefreshAllUsage} refreshingAllUsage={refreshingAllUsage}
        onConsumeQuotaMany={onConsumeQuotaMany} onDeleteMany={onDeleteMany}
        onEnableMany={onEnableMany} onDisableMany={onDisableMany}
        onAccountGroupChange={onAccountGroupChange}
        onAutoSwitchEnabledChange={onAutoSwitchEnabledChange} autoSwitchBusyAccountId={autoSwitchBusyAccountId}
        onAutoSwitchPriorityChange={onAutoSwitchPriorityChange}
        autoSwitchPriorityBusyAccountId={autoSwitchPriorityBusyAccountId}
        onAutoSwitchThresholdChange={onAutoSwitchThresholdChange}
        autoSwitchThresholdBusyAccountId={autoSwitchThresholdBusyAccountId}
        autoSwitchOnQuotaExhaustion={localProxy?.autoSwitchOnQuotaExhaustion ?? false}
        customAutoSwitchPriorityEnabled={localProxy?.customAutoSwitchPriorityEnabled ?? false}
        customAutoSwitchThresholdEnabled={localProxy?.customAutoSwitchThresholdEnabled ?? false}
        globalAutoSwitchThreshold={localProxy?.globalAutoSwitchThreshold ?? 0}
        onGlobalAutoSwitchThresholdChange={onGlobalAutoSwitchThresholdChange}
        onSaveNote={onSaveNote}
        onLoadAccountDetails={onLoadAccountDetails}
        resetCredits={resetCredits} onLoadResetCredits={onLoadResetCredits}
        onUseResetCredit={onUseResetCredit} resetCreditBusyAccountId={resetCreditBusyAccountId}
        hotSwitchEnabled={hotSwitchEnabled} fastModeEnabled={localProxy?.fastModeEnabled ?? false}
        privacyMode={privacyMode}
        privacyModeLoading={privacyModeLoading} onPrivacyModeChange={onPrivacyModeChange}
        hideAccountNotes={hideAccountNotes}
        concurrentAccountRoutingEnabled={localProxy?.concurrentAccountRoutingEnabled ?? false}
        concurrentAccountGroup={localProxy?.concurrentAccountGroup ?? null}
        concurrentAccountRoutingBusy={proxyBusy}
        onConcurrentAccountRoutingChange={onConcurrentRoutingChange}
        showUsageNetworkErrors={showUsageNetworkErrors} displayMode={displayMode}
        openaiAuthAccountId={localProxy?.openaiAuthAccountId ?? null} openaiAuthBusy={proxyBusy}
        onOpenaiAuthAccountChange={onOpenaiAuthAccountChange}
        onOpenFingerprint={onOpenFingerprint}
        tokenUsageRefreshSeconds={tokenUsageRefreshSeconds}
        language={language} t={t} />
    </div>
  );
}
