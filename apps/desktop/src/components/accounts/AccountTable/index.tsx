import { watchLocalGuiTool } from "../../../api/guiToolUpdates";
import { uiText } from '../../../../../../shared/localization/uiText';
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTableScrollHeight } from '../../../hooks/useTableScrollHeight';
import type { MouseEvent } from "react";
import { createPortal } from "react-dom";
import {
  Button,
  Checkbox,
  Dropdown,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { CalendarClock, CircleHelp, Columns3, Copy, Fingerprint, Gauge, GripVertical, LogIn, LogOut, Lock, MoreHorizontal, Pencil, RefreshCw, ListOrdered, ToggleLeft, ToggleRight, Trash2 } from "lucide-react";
import {
  loadAccountTokenUsage,
  loadProxySessions,
  subscribeToTokenUsageChanges,
} from "../../../api/backend";
import type { Language, Translate } from "../../../i18n";
import type { AccountDisplayMode } from "../../../hooks/useAccountDisplayMode";
import { useGpt56SolContextWindow } from "../../../hooks/useGpt56SolContextWindow";
import type {
  Account,
  AccountDetailsDraft,
  AccountTokenUsageTotals,
  Provider,
  ResetCreditsLoadState,
} from "../../../types";
import { accountExpirationDate } from "../../../utils/expiration";
import { maskAccountEmail } from "../../../../../../shared/accounts/privacy";
import { accountSource, accountSourceLabel } from "../../../../../../shared/accounts/source";
import {
  AntigravityWindowUsage, AntigravityUsageDetails, AntigravityCredits,
} from "../../../../../../shared/accounts/AntigravityUsage";
import { AntigravityAccountActions } from "../../../../../../shared/accounts/AntigravityAccountActions";
import type { AntigravityManagement } from "../../../../../../shared/accounts/useAntigravityAccounts";
import { accountUsageCell, antigravityTableRow, isAntigravityRow, type AccountTableRow,
  type AntigravityTableRow } from "./rows";
import { ClaudeAccountActions } from "../ClaudeAccountActions";
import { useThreadLongPress } from "../../../../../../shared/chat/useThreadLongPress";
import { shouldShowUsageError } from "../../../utils/usageErrors";
import { formatRemoteError } from "../../../../../../shared/localization/errors";
import {
  formatEstimatedCost,
  invalidateCustomTokenCostRulesCache,
  TOKEN_COST_CUSTOM_RULES_EVENT,
} from "../../../utils/tokenCost";
import { TOKEN_COST_REFERENCE_MODEL_EVENT } from "../../../utils/tokenCostPresets";
import {
  FAST_MODE_COST_MULTIPLIER_EVENT,
  FAST_MODE_COST_MULTIPLIER_STORAGE_KEY,
} from "../../../utils/tokenCostFastMode";
import {
  LONG_CONTEXT_COST_EVENT, LONG_CONTEXT_COST_STORAGE_KEY, MODEL_LONG_CONTEXT_THRESHOLD_STORAGE_KEY,
} from "../../../utils/tokenCostLongContext";
import { TokenCostColumnTitle, useTokenCostDisplaySettings } from "../../TokenCostUnitSettings";
import { AccountNoteModal } from "../../modals/AccountNoteModal";
import { AccountExpandedPanel } from "../AccountExpandedPanel";
import { AccountAvatar } from "../AccountAvatar";
import { AccountCardFooter } from "../AccountCardFooter";
import { accountCardLabels } from "@remoteai/i18n/copy/desktop/accountCardLabels";
import { AccountCredits, AccountCreditsTitle } from "../AccountCredits";
import { AccountCardAutoSwitchSettings } from "../AccountCardAutoSwitchSettings";
import { AccountGroupCell, ConcurrentRoutingControl } from "../AccountGroupControls";
import { AccountUseActionIcon } from "../AccountUseActionIcon";
import { OfficialContextSettings } from "../OfficialContextSettings";
import { UsageMeter, UsageRefreshAge } from "../UsageMeter";
import { canReceiveConcurrentConversation } from "../concurrentAccountEligibility";
import { createAccountTokenUsageLookup } from "../accountCardUsage";
import { useOfficialUsage } from "../../../hooks/useOfficialUsage";
import { officialUsageLabels } from "@remoteai/i18n/copy/client/officialUsageLabels";
import { AvailableQuota } from "../../TokenUsageDashboard/OfficialAccountUsage";
import { getSwitchableAccounts } from "../accountSelectors";
import { confirmOfficialAuthAccountChange } from "../confirmOfficialAuthAccountChange";
import styles from "./index.module.less";
import { isAccountControlTarget } from "./accountAreaInteraction";
import { AccountOrderModal } from "./AccountOrderModal";
import { accountOrderLabels } from "@remoteai/i18n/copy/desktop/accountOrderLabels";
import { useAccountOrder, type AccountSortOrder } from "./useAccountOrder";
import {
  AccountNoteEditButton,
  AccountPrivacyToggle,
  AccountResetCreditCount,
  AutoSwitchPriorityInput,
  AutoSwitchThresholdInput,
  canEditAccountMetadata,
  CompactDailyTokenChart,
  CopyableAccountEmail,
  GlobalAutoSwitchThresholdControl,
  needsAccountAttention,
  resetCreditsCount,
  ResetCreditsModal,
} from "../AccountTableParts";

interface AccountTableProps {
  active: boolean;
  accounts: Account[];
  antigravity?: AntigravityManagement;
  accountGroups: string[];
  providers: Provider[];
  busyAccountId: string | null;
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
  autoSwitchOnQuotaExhaustion: boolean;
  customAutoSwitchPriorityEnabled: boolean;
  customAutoSwitchThresholdEnabled: boolean;
  globalAutoSwitchThreshold: number;
  onGlobalAutoSwitchThresholdChange: (threshold: number) => Promise<boolean>;
  onSaveNote: (id: string, details: AccountDetailsDraft) => Promise<boolean>;
  onLoadAccountDetails: (id: string) => Promise<Account | null>;
  resetCredits: Record<string, ResetCreditsLoadState>;
  onLoadResetCredits: (id: string, force?: boolean) => void;
  onUseResetCredit: (id: string) => void;
  resetCreditBusyAccountId: string | null;
  hotSwitchEnabled: boolean;
  fastModeEnabled: boolean;
  proxySpeedControl?: ReactNode;
  concurrentAccountRoutingEnabled: boolean;
  concurrentAccountGroup: string | null;
  concurrentAccountRoutingBusy: boolean;
  onConcurrentAccountRoutingChange: (enabled: boolean, group: string | null) => void;
  openaiAuthAccountId: string | null;
  openaiAuthBusy: boolean;
  onOpenaiAuthAccountChange: (accountId: string | null) => void;
  onOpenFingerprint?: (account: Account) => void;
  privacyMode: boolean;
  privacyModeLoading: boolean;
  onPrivacyModeChange: (enabled: boolean) => void;
  hideAccountNotes: boolean;
  showUsageNetworkErrors: boolean;
  displayMode: AccountDisplayMode;
  tokenUsageRefreshSeconds: number;
  language: Language;
  t: Translate;
}

const HIDDEN_COLUMNS_STORAGE_KEY = "codex-switch:account-table-hidden-columns";
const GROUP_COLUMN_PREFERENCE_STORAGE_KEY = "codex-switch:account-table-group-column-preference";

const ACCOUNT_TABLE_COLUMN_KEYS = [
  "account",
  "source",
  "group",
  "fiveHours",
  "oneWeek",
  "credits",
  "tokenTotals",
  "estimatedCost",
  "availableQuota",
  "autoSwitchPriority",
  "autoSwitchThreshold",
  "actions",
] as const;
type AccountTableColumnKey = typeof ACCOUNT_TABLE_COLUMN_KEYS[number];
type ReorderableAccountTableColumnKey = Exclude<AccountTableColumnKey, "account" | "actions">;
const REORDERABLE_ACCOUNT_TABLE_COLUMN_KEYS: ReorderableAccountTableColumnKey[] = [
  "source",
  "group",
  "fiveHours",
  "oneWeek",
  "credits",
  "tokenTotals",
  "estimatedCost",
  "availableQuota",
  "autoSwitchPriority",
  "autoSwitchThreshold",
];
const COLUMN_ORDER_STORAGE_KEY = "codex-switch:account-table-column-order";

interface AccountContextMenu {
  accountId: string;
  x: number;
  y: number;
}

const ACCOUNT_CONTEXT_MENU_WIDTH = 220;
const ACCOUNT_CONTEXT_MENU_HEIGHT = {
  hotSwitch: 352,
  directSwitch: 276,
} as const;

function contextMenuPosition(event: { clientX: number; clientY: number }, menuHeight: number) {
  return {
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - ACCOUNT_CONTEXT_MENU_WIDTH - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
  };
}

function isAccountTableColumnKey(value: unknown): value is AccountTableColumnKey {
  return typeof value === "string"
    && (ACCOUNT_TABLE_COLUMN_KEYS as readonly string[]).includes(value);
}

function loadHiddenColumns(): AccountTableColumnKey[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(HIDDEN_COLUMNS_STORAGE_KEY) ?? "[]");
    const stored = Array.isArray(parsed) ? parsed.filter(isAccountTableColumnKey) : [];
    const groupPreferenceSaved = window.localStorage.getItem(GROUP_COLUMN_PREFERENCE_STORAGE_KEY) === "true";
    return [...new Set(groupPreferenceSaved ? stored : [...stored, "group" as const])];
  } catch {
    return ["group"];
  }
}

function persistHiddenColumns(columns: AccountTableColumnKey[]) {
  window.localStorage.setItem(HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify(columns));
}

function isReorderableAccountTableColumnKey(value: unknown): value is ReorderableAccountTableColumnKey {
  return typeof value === "string"
    && REORDERABLE_ACCOUNT_TABLE_COLUMN_KEYS.includes(value as ReorderableAccountTableColumnKey);
}

function loadColumnOrder(): ReorderableAccountTableColumnKey[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(COLUMN_ORDER_STORAGE_KEY) ?? "[]");
    const stored = Array.isArray(parsed)
      ? [...new Set(parsed.filter(isReorderableAccountTableColumnKey))]
      : [];
    return [
      ...stored,
      ...REORDERABLE_ACCOUNT_TABLE_COLUMN_KEYS.filter((key) => !stored.includes(key)),
    ];
  } catch {
    return [...REORDERABLE_ACCOUNT_TABLE_COLUMN_KEYS];
  }
}

function persistColumnOrder(columns: ReorderableAccountTableColumnKey[]) {
  try {
    window.localStorage.setItem(COLUMN_ORDER_STORAGE_KEY, JSON.stringify(columns));
  } catch {
    // Keep the in-memory order when local storage is unavailable.
  }
}

function usageRemainingSortValue(row: AccountTableRow, window: "primary" | "secondary") {
  if (isAntigravityRow(row)) {
    const period = window === "primary" ? "5h" : "weekly";
    const values = row.quota?.windows.filter(quota => quota.window === period)
      .flatMap(quota => quota.remainingPercent ?? []) ?? [];
    return values.length ? Math.min(...values) : Number.NEGATIVE_INFINITY;
  }
  return row.usage[window]?.remainingPercent ?? Number.NEGATIVE_INFINITY;
}

function isAccountDisabled(account: Account, hotSwitchEnabled: boolean) {
  if (account.accountSource === "claudeCode") return false;
  return hotSwitchEnabled && !account.autoSwitchEnabled;
}

function isAccountHighlighted(
  account: Account,
  concurrentRoutingActive: boolean,
  accountGroup: string | null,
  minimumPrimaryRemaining: number | null,
) {
  return concurrentRoutingActive && account.accountSource !== "claudeCode"
    ? canReceiveConcurrentConversation(account, { accountGroup, minimumPrimaryRemaining })
    : account.active;
}

function rowNeedsAttention(row: AccountTableRow, hotSwitch: boolean, showNetworkErrors: boolean) {
  return !isAntigravityRow(row) && needsAccountAttention(row, hotSwitch, showNetworkErrors);
}

function compareKeepingAttentionLast(
  left: AccountTableRow,
  right: AccountTableRow,
  hotSwitchEnabled: boolean,
  showUsageNetworkErrors: boolean,
  sortOrder: AccountSortOrder | null | undefined,
  compare: (left: AccountTableRow, right: AccountTableRow) => number,
) {
  const attentionOrder = Number(rowNeedsAttention(left, hotSwitchEnabled, showUsageNetworkErrors))
    - Number(rowNeedsAttention(right, hotSwitchEnabled, showUsageNetworkErrors));
  if (attentionOrder !== 0) return sortOrder === "descend" ? -attentionOrder : attentionOrder;
  return compare(left, right);
}

export function AccountTable({
  active,
  accounts,
  antigravity,
  accountGroups,
  providers,
  busyAccountId,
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
  autoSwitchOnQuotaExhaustion,
  customAutoSwitchPriorityEnabled,
  customAutoSwitchThresholdEnabled,
  globalAutoSwitchThreshold,
  onGlobalAutoSwitchThresholdChange,
  onSaveNote,
  onLoadAccountDetails,
  resetCredits,
  onLoadResetCredits,
  onUseResetCredit,
  resetCreditBusyAccountId,
  hotSwitchEnabled,
  fastModeEnabled,
  proxySpeedControl,
  concurrentAccountRoutingEnabled,
  concurrentAccountGroup,
  concurrentAccountRoutingBusy,
  onConcurrentAccountRoutingChange,
  openaiAuthAccountId,
  openaiAuthBusy,
  onOpenaiAuthAccountChange,
  onOpenFingerprint = () => undefined,
  privacyMode,
  privacyModeLoading,
  onPrivacyModeChange,
  hideAccountNotes,
  showUsageNetworkErrors,
  displayMode,
  tokenUsageRefreshSeconds,
  language,
  t,
}: AccountTableProps) {
  const concurrentRoutingActive = hotSwitchEnabled && concurrentAccountRoutingEnabled;
  const accountGestures = useThreadLongPress(({ target, x, y }) => {
    const accountId = target.getAttribute('data-row-key') || target.dataset.accountId;
    if (!accountId) return;
    setTableActionMenuAccountId(null);
    setContextMenu({ accountId, ...contextMenuPosition({ clientX: x, clientY: y },
      ACCOUNT_CONTEXT_MENU_HEIGHT.directSwitch) });
  });
  const groups = useMemo(() => [...new Set([
    ...accountGroups,
    ...accounts.map((account) => account.group),
  ].filter(Boolean))], [accountGroups, accounts]);
  const { tableWrapRef, tableScrollY } = useTableScrollHeight(
    '.account-table-toolbar', active && displayMode === 'table',
  );
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [loadingAccountDetailsId, setLoadingAccountDetailsId] = useState<string | null>(null);
  const [resetCreditsAccount, setResetCreditsAccount] = useState<Account | null>(null);
  const [contextMenu, setContextMenu] = useState<AccountContextMenu | null>(null);
  const [tableActionMenuAccountId, setTableActionMenuAccountId] = useState<string | null>(null);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [bulkConsumeQuotaConfirmOpen, setBulkConsumeQuotaConfirmOpen] = useState(false);
  const [bulkConsumeQuotaBusy, setBulkConsumeQuotaBusy] = useState(false);
  const [bulkDeleteBusy, setBulkDeleteBusy] = useState(false);
  const [bulkEnableBusy, setBulkEnableBusy] = useState(false);
  const [bulkDisableBusy, setBulkDisableBusy] = useState(false);
  const [openaiAuthPendingAccountId, setOpenaiAuthPendingAccountId] = useState<string | null>(null);
  const [accountOrderOpen, setAccountOrderOpen] = useState(false);
  const [hiddenColumns, setHiddenColumns] = useState<AccountTableColumnKey[]>(loadHiddenColumns);
  const [columnOrder, setColumnOrder] = useState<ReorderableAccountTableColumnKey[]>(loadColumnOrder);
  const draggedColumnRef = useRef<ReorderableAccountTableColumnKey | null>(null);
  const [draggedColumn, setDraggedColumn] = useState<ReorderableAccountTableColumnKey | null>(null);
  const [dragTargetColumn, setDragTargetColumn] = useState<ReorderableAccountTableColumnKey | null>(null);
  const modelContextWindow = useGpt56SolContextWindow();
  const [accountTokenUsage, setAccountTokenUsage] = useState<AccountTokenUsageTotals[]>([]);
  const officialUsage = useOfficialUsage({ active, refreshSeconds: tokenUsageRefreshSeconds });
  const officialUsageById = useMemo(() => new Map(officialUsage.accounts.map((account) => [account.accountId, account])),
    [officialUsage.accounts]);
  const accountUsageRefreshing = useRef(false);
  const refreshCurrentAccountUsage = useRef<(() => void) | null>(null);
  const [accountConversationCounts, setAccountConversationCounts] = useState<Record<string, number>>({});
  const tokenCostDisplay = useTokenCostDisplaySettings();
  const [cardTopbarHost, setCardTopbarHost] = useState<HTMLElement | null>(null);
  const openAccountDetails = (account: Account) => {
    setEditingAccount(account);
    setLoadingAccountDetailsId(account.id);
    void onLoadAccountDetails(account.id)
      .then((latest) => {
        setEditingAccount((current) => current?.id === account.id ? latest : current);
      })
      .finally(() => {
        setLoadingAccountDetailsId((current) => current === account.id ? null : current);
      });
  };
  useEffect(() => {
    const showCardControls = active && displayMode === "cards";
    setCardTopbarHost(showCardControls ? document.getElementById("account-card-topbar-controls") : null);
  }, [active, displayMode]);
  useEffect(() => {
    const closeContextMenu = (event: PointerEvent) => {
      if (event.target instanceof Element
        && event.target.closest(".ant-popconfirm, .ant-dropdown, .ant-modal-root")) return;
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("pointerdown", closeContextMenu);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeContextMenu);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);
  useEffect(() => {
    // Persisted usage remains available while proxy status is loading or the proxy is stopped.
    if (!active) return undefined;
    let mounted = true;
    let dirty = false;
    const refresh = async () => {
      if (!mounted) return;
      if (accountUsageRefreshing.current) { dirty = true; return; }
      dirty = false;
      accountUsageRefreshing.current = true;
      try {
        const today = new Date();
        const startTs = new Date(
          today.getFullYear(),
          today.getMonth(),
          today.getDate(),
        ).getTime() / 1_000;
        const totals = await loadAccountTokenUsage(startTs, providers);
        if (mounted) setAccountTokenUsage(totals);
      } catch {
        // Keep the last successful totals; quota rendering must not fail with token statistics.
      } finally {
        accountUsageRefreshing.current = false;
        // If pricing or visibility changed mid-request, refresh with the latest inputs after it settles.
        if (!mounted || dirty) refreshCurrentAccountUsage.current?.();
      }
    };
    refreshCurrentAccountUsage.current = () => void refresh();
    void refresh();
    const unsubscribe = subscribeToTokenUsageChanges(() => void refresh());
    const refreshStoredMultiplier = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage
        || (event.key !== null && event.key !== FAST_MODE_COST_MULTIPLIER_STORAGE_KEY
          && event.key !== LONG_CONTEXT_COST_STORAGE_KEY
          && event.key !== MODEL_LONG_CONTEXT_THRESHOLD_STORAGE_KEY)) return;
      invalidateCustomTokenCostRulesCache();
      void refresh();
    };
    window.addEventListener(TOKEN_COST_CUSTOM_RULES_EVENT, refresh);
    window.addEventListener(TOKEN_COST_REFERENCE_MODEL_EVENT, refresh);
    window.addEventListener(FAST_MODE_COST_MULTIPLIER_EVENT, refresh);
    window.addEventListener(LONG_CONTEXT_COST_EVENT, refresh);
    window.addEventListener("storage", refreshStoredMultiplier);
    return () => {
      mounted = false;
      refreshCurrentAccountUsage.current = null;
      unsubscribe();
      window.removeEventListener(TOKEN_COST_CUSTOM_RULES_EVENT, refresh);
      window.removeEventListener(TOKEN_COST_REFERENCE_MODEL_EVENT, refresh);
      window.removeEventListener(FAST_MODE_COST_MULTIPLIER_EVENT, refresh);
      window.removeEventListener(LONG_CONTEXT_COST_EVENT, refresh);
      window.removeEventListener("storage", refreshStoredMultiplier);
    };
  }, [active, providers, tokenUsageRefreshSeconds]);
  useEffect(() => {
    if (!active) return;
    if (!concurrentRoutingActive) {
      setAccountConversationCounts({});
      return undefined;
    }
    let mounted = true;
    const accountIds = new Set(accounts.map(account => account.id));
    const accept = (sessions: Awaited<ReturnType<typeof loadProxySessions>>) => {
      if (!mounted) return;
      const counts: Record<string, number> = {};
      sessions.forEach(session => {
        const accountId = session.accountId;
        if (session.concurrentRouted && session.activeRequests > 0 && accountId && accountIds.has(accountId)) {
          counts[accountId] = (counts[accountId] ?? 0) + 1;
        }
      });
      setAccountConversationCounts(counts);
    };
    const stop = watchLocalGuiTool({ operation: "proxySessions" }, accept, () => {
      void loadProxySessions().then(accept).catch(() => undefined);
    });
    return () => { mounted = false; stop(); };
  }, [active, accounts, concurrentRoutingActive]);
  useEffect(() => {
    const accountIds = new Set(accounts.map((account) => account.id));
    setSelectedAccountIds((current) => {
      const next = current.filter((id) => accountIds.has(id));
      return next.length === current.length && next.every((id, index) => id === current[index]) ? current : next;
    });
  }, [accounts]);
  useEffect(() => {
    if (!openaiAuthBusy) setOpenaiAuthPendingAccountId(null);
  }, [openaiAuthBusy]);
  const customPriorityActive = hotSwitchEnabled
    && autoSwitchOnQuotaExhaustion
    && customAutoSwitchPriorityEnabled;
  const customThresholdActive = hotSwitchEnabled
    && autoSwitchOnQuotaExhaustion
    && customAutoSwitchThresholdEnabled;
  const usageForAccount = useMemo(
    () => createAccountTokenUsageLookup(accounts, accountTokenUsage),
    [accounts, accountTokenUsage],
  );
  const tableRows = useMemo(() => [...accounts, ...(antigravity?.accounts.map(antigravityTableRow) ?? [])],
    [accounts, antigravity?.accounts, language]);
  const defaultOrderedAccounts = useMemo(() => [...tableRows].sort(
    (left, right) => Number(rowNeedsAttention(left, hotSwitchEnabled, showUsageNetworkErrors))
      - Number(rowNeedsAttention(right, hotSwitchEnabled, showUsageNetworkErrors)),
  ), [tableRows, hotSwitchEnabled, showUsageNetworkErrors]);
  const { orderedAccounts, columnSort, handleTableChange, saveOrder } = useAccountOrder(defaultOrderedAccounts);
  const selectedAccountIdSet = new Set(selectedAccountIds);
  const consumableSelectedAccountIds = accounts
    .filter((account) => selectedAccountIdSet.has(account.id) && account.accountSource !== "claudeCode" && account.autoSwitchEnabled)
    .map((account) => account.id);
  const deletableSelectedAccountIds = accounts
    .filter((account) => selectedAccountIdSet.has(account.id) && !account.active)
    .map((account) => account.id);
  const enableableSelectedAccountIds = accounts
    .filter((account) => selectedAccountIdSet.has(account.id) && account.accountSource !== "claudeCode" && !account.autoSwitchEnabled)
    .map((account) => account.id);
  const disableableSelectedAccountIds = accounts
    .filter((account) => selectedAccountIdSet.has(account.id) && account.accountSource !== "claudeCode" && account.autoSwitchEnabled)
    .map((account) => account.id);
  const activeAccount = accounts.find((account) => account.active && account.accountSource !== "claudeCode") ?? null;
  const requestOpenaiAuthAccountChange = (accountId: string | null) => {
    if (openaiAuthBusy || accountId === openaiAuthAccountId) return;
    confirmOfficialAuthAccountChange({
      accountId,
      currentAccountId: openaiAuthAccountId,
      t,
      onConfirm: (confirmedAccountId) => {
        setOpenaiAuthPendingAccountId(confirmedAccountId ?? openaiAuthAccountId);
        onOpenaiAuthAccountChange(confirmedAccountId);
      },
    });
  };
  const accountSummaryLabel = (account: { email: string }) =>
    privacyMode ? maskAccountEmail(account.email) : account.email;
  const switchableAccounts = useMemo(
    () => getSwitchableAccounts(accounts, hotSwitchEnabled),
    [accounts, hotSwitchEnabled],
  );
  const switchableAccountIds = new Set(switchableAccounts.map((account) => account.id));
  const canSwitchFromAccountArea = (account: Account) => (!concurrentRoutingActive || account.accountSource === "claudeCode")
    && !account.active && busyAccountId !== account.id && switchableAccountIds.has(account.id);
  const handleAccountAreaClick = (event: MouseEvent<HTMLElement>, account: Account) => {
    if (isAccountControlTarget(event.target)) return;
    setContextMenu(null);
    if (canSwitchFromAccountArea(account)) onSwitch(account.id);
  };
  const accountSelectAccounts = activeAccount && !switchableAccountIds.has(activeAccount.id)
    ? [...switchableAccounts, activeAccount]
    : switchableAccounts;
  const managedAccounts = antigravity?.accounts.filter(account => account.proxyRunning !== undefined) ?? [];
  const activeManaged = managedAccounts.find(account => account.active);
  const currentAccount = activeManaged ?? activeAccount;
  const switchingAccount = busyAccountId !== null || Boolean(antigravity?.busy);
  const accountSelectOptions = [
    ...accountSelectAccounts.filter(account => account.accountSource !== "claudeCode").map(account => ({
      label: accountSummaryLabel(account), value: account.id, disabled: !switchableAccountIds.has(account.id),
    })),
    ...managedAccounts.map(account => ({
      label: `${accountSummaryLabel(account)} · Antigravity`, value: account.id, disabled: !account.proxyRunning,
    })),
  ];
  const changeCurrentAccount = (id?: string) => {
    if (switchingAccount || id === currentAccount?.id) return;
    if (!id) {
      if (activeManaged) void antigravity?.perform("deactivate", activeManaged.id);
      else if (activeAccount) onDeactivate(activeAccount.id);
    } else if (managedAccounts.some(account => account.id === id)) {
      void antigravity?.perform("activate", id);
    } else onSwitch(id);
  };
  const antigravityActions = (account: AntigravityTableRow, onChoose?: () => void) => antigravity &&
    <AntigravityAccountActions manager={antigravity} account={account} label={t("table.moreActions")}
      labels={{ activate: t("table.switch"), deactivate: t("table.deactivate") }} onChoose={onChoose} />;
  const columns: ColumnsType<AccountTableRow> = [
    Table.EXPAND_COLUMN as ColumnsType<AccountTableRow>[number],
    {
      title: (
        <span className="account-column-title">
          <span>{t("table.account")}</span>
          <AccountPrivacyToggle enabled={privacyMode} loading={privacyModeLoading}
            onChange={onPrivacyModeChange} t={t} />
          <Tooltip title={accountOrderLabels(language).title} styles={{ root: { maxWidth: 400 } }}>
            <Button type="text" size="small" className="account-privacy-toggle"
              aria-label={accountOrderLabels(language).title} icon={<ListOrdered size={16} />}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); setAccountOrderOpen(true); }} />
          </Tooltip>
        </span>
      ), key: "account", dataIndex: "email", width: 280, fixed: "left",
      showSorterTooltip: { target: "sorter-icon", styles: { root: { maxWidth: 400 } } },
      sortOrder: columnSort?.column === "account" ? columnSort.order : null,
      sorter: (left, right, sortOrder) => compareKeepingAttentionLast(
        left,
        right,
        hotSwitchEnabled,
        showUsageNetworkErrors,
        sortOrder,
        (first, second) => first.email.localeCompare(second.email),
      ),
      filters: [
        { text: t("table.filterNormal"), value: "normal" },
        { text: t("table.filterError"), value: "error" },
      ],
      onFilter: (value, account) => value === "error"
        ? rowNeedsAttention(account, hotSwitchEnabled, showUsageNetworkErrors)
        : !rowNeedsAttention(account, hotSwitchEnabled, showUsageNetworkErrors),
      render: (_, account) => isAntigravityRow(account) ? (
        <div className="account-cell">
          <div className="table-avatar-wrap"><AccountAvatar email={account.email} disabled={false}
            officialAuthActive={false} busy={false} variant="table" onClearOfficialAuth={() => undefined} t={t} /></div>
          <div className="account-primary">
            <CopyableAccountEmail email={account.email}
              displayEmail={privacyMode ? maskAccountEmail(account.email) : account.email} t={t} />
            <div className="account-meta"><Tag className="plan-tag">{account.plan}</Tag></div>
          </div>
        </div>
      ) : (
        <div className="account-cell">
          <div className="table-avatar-wrap">
            <AccountAvatar email={account.email} disabled={isAccountDisabled(account, hotSwitchEnabled)}
              officialAuthActive={openaiAuthAccountId === account.id} busy={openaiAuthBusy} variant="table"
              onClearOfficialAuth={() => requestOpenaiAuthAccountChange(null)} t={t} />
            {concurrentRoutingActive && account.autoSwitchEnabled
              && (accountConversationCounts[account.id] ?? 0) > 0 && (
              <span className="account-conversation-count"
                title={t("table.conversationCount", { count: accountConversationCounts[account.id] })}
                aria-label={t("table.conversationCount", { count: accountConversationCounts[account.id] })}>
                {accountConversationCounts[account.id] > 99 ? "99+" : accountConversationCounts[account.id]}
              </span>
            )}
          </div>
          <div className="account-primary">
            <div className="account-email-row">
              <CopyableAccountEmail email={account.email}
                displayEmail={privacyMode ? maskAccountEmail(account.email) : account.email} t={t} />
              <AccountResetCreditCount count={resetCreditsCount(resetCredits[account.id])} language={language} />
            </div>
            <AccountNoteEditButton account={account} hideAccountNotes={hideAccountNotes}
              onEdit={() => openAccountDetails(account)} t={t} />
            <div className="account-meta">
              <Tooltip title={account.accountId ? t("table.workspace", { id: account.accountId }) : t("table.personal")}>
                <Tag className="plan-tag">{account.plan || "ChatGPT"}</Tag>
              </Tooltip>
              {account.official && <Tag className="official-account-tag">{t("table.official")}</Tag>}
              <div className="updated-cell">
                {accountExpirationDate(account.expiresAt, account.usage.apiExpiresAt) && (
                  <span className="plan-expiration">{t("table.expiresAt", {
                    date: accountExpirationDate(account.expiresAt, account.usage.apiExpiresAt) ?? "",
                  })}</span>
                )}
                {shouldShowUsageError(account.usage.error, showUsageNetworkErrors)
                  && <Tooltip title={formatRemoteError(language, account.usage.error)}>
                    <Tag color="error" className="account-error-tag" icon={<CircleHelp size={12} aria-hidden="true" />}>
                      {t("table.error")}
                    </Tag>
                  </Tooltip>}
              </div>
            </div>
          </div>
        </div>
      ),
    },
    {
      title: uiText("client.officialAccounts.source"), key: "source", width: 130,
      filters: [...new Set(tableRows.map(accountSource))].map((source) => ({
        text: accountSourceLabel({ accountSource: source }), value: source,
      })),
      onFilter: (value, account) => accountSource(account) === value,
      render: (_, account) => <Tag>{accountSourceLabel(account)}</Tag>,
    },
    {
      title: t("accounts.group.column"), key: "group", dataIndex: "group", width: 150,
      sortOrder: columnSort?.column === "group" ? columnSort.order : null,
      sorter: (left, right) => (left.group ?? "").localeCompare(right.group ?? ""),
      filters: [
        { text: t("accounts.group.ungrouped"), value: "" },
        ...groups.map((group) => ({ text: group, value: group })),
      ],
      onFilter: (value, account) => account.group === value,
      render: accountUsageCell(account => <AccountGroupCell account={account} groups={groups}
        onChange={onAccountGroupChange} t={t} />),
    },
    {
      title: t("table.fiveHours"), key: "fiveHours", width: 260,
      sorter: (left, right, sortOrder) => compareKeepingAttentionLast(
        left,
        right,
        hotSwitchEnabled,
        showUsageNetworkErrors,
        sortOrder,
        (first, second) => usageRemainingSortValue(first, "primary") - usageRemainingSortValue(second, "primary"),
      ),
      sortOrder: columnSort?.column === "fiveHours" ? columnSort.order : null,
      // OpenAI currently reports the primary (5-hour) quota with a weekly reset window.
      // Render its reset time like the weekly quota so it does not show a misleading 5-hour countdown.
      render: (_, account) => isAntigravityRow(account)
        ? <AntigravityWindowUsage usage={account.quota} window="5h" />
        : <UsageMeter window={account.usage.primary} resetWindow="oneWeek"
        fetchedAt={account.usage.fetchedAt} language={language} t={t} />,
    },
    {
      title: t("table.oneWeek"), key: "oneWeek", width: 260,
      sorter: (left, right, sortOrder) => compareKeepingAttentionLast(
        left,
        right,
        hotSwitchEnabled,
        showUsageNetworkErrors,
        sortOrder,
        (first, second) => usageRemainingSortValue(first, "secondary") - usageRemainingSortValue(second, "secondary"),
      ),
      sortOrder: columnSort?.column === "oneWeek" ? columnSort.order : null,
      render: (_, account) => isAntigravityRow(account)
        ? <AntigravityWindowUsage usage={account.quota} window="weekly" />
        : <UsageMeter window={account.usage.secondary} resetWindow="oneWeek"
        language={language} t={t} />,
    },
    {
      title: <AccountCreditsTitle refreshing={refreshingAllUsage} onRefresh={onRefreshAllUsage} t={t} />,
      key: "credits", width: 140, align: "center" as const,
      render: (_, account) => isAntigravityRow(account) ? <AntigravityCredits usage={account.quota} />
        : <AccountCredits credits={account.usage.credits} language={language} t={t} />,
    },
    {
      title: t("table.tokenTotals"), key: "tokenTotals", width: 92, align: "center" as const,
      render: accountUsageCell(account => (
        <div className="account-token-chart-cell">
          <CompactDailyTokenChart
            totals={usageForAccount(account).totals}
            language={language} />
        </div>
      )),
    },
    {
      title: <TokenCostColumnTitle label={t("table.estimatedTokenCost")}
        settings={tokenCostDisplay} providers={providers} t={t} />,
      key: "estimatedCost", width: 145, align: "center" as const,
      render: accountUsageCell(account => {
        const usage = usageForAccount(account);
        return <Tooltip title={t("table.estimatedTokenCostHint", { unit: tokenCostDisplay.unit })}
          styles={{ root: { maxWidth: 400 } }}>
          <strong className={`account-token-cost${fastModeEnabled ? " token-cost-burning" : ""}`}>
            {formatEstimatedCost(usage.estimatedCost, tokenCostDisplay)}
          </strong>
        </Tooltip>;
      }),
    },
    {
      title: officialUsageLabels(language, tokenCostDisplay.unit).remaining,
      key: "availableQuota", width: 190, align: "center" as const,
      render: accountUsageCell(account => <strong>
        <AvailableQuota account={officialUsageById.get(account.id)} language={language} settings={tokenCostDisplay} />
      </strong>),
    },
    ...(customPriorityActive ? [{
      title: t("table.autoSwitchPriority"), key: "autoSwitchPriority", width: 150,
      align: "center" as const, fixed: "right" as const,
      render: accountUsageCell(account => (
        <AutoSwitchPriorityInput account={account} t={t}
          disabled={account.accountSource === "claudeCode" || autoSwitchPriorityBusyAccountId !== null}
          onSave={onAutoSwitchPriorityChange} />
      )),
    }] : []),
    ...(customThresholdActive ? [{
      title: <GlobalAutoSwitchThresholdControl threshold={globalAutoSwitchThreshold}
        disabled={concurrentAccountRoutingBusy}
        onSave={onGlobalAutoSwitchThresholdChange} t={t} />,
      key: "autoSwitchThreshold", width: 170,
      align: "center" as const, fixed: "right" as const,
      render: accountUsageCell(account => (
        <AutoSwitchThresholdInput account={account}
          disabled={account.accountSource === "claudeCode" || autoSwitchThresholdBusyAccountId !== null}
          onSave={onAutoSwitchThresholdChange} t={t} />
      )),
    }] : []),
    {
      title: t("table.actions"), key: "actions", width: 95, align: "center", fixed: "right",
      className: "account-actions-column",
      render: (_, account) => {
        if (isAntigravityRow(account)) return antigravityActions(account);
        if (account.accountSource === "claudeCode") return <ClaudeAccountActions account={account}
          busy={busyAccountId === account.id} onSwitch={onSwitch} onDeactivate={onDeactivate}
          onRefresh={onRefresh} onDelete={onDelete} t={t} />;
        const waiting = busyAccountId === account.id;
        const resetWaiting = resetCreditBusyAccountId === account.id;
        const officialAuthActive = openaiAuthAccountId === account.id;
        const officialAuthUnsupported = Boolean(account.agentIdentity) && !officialAuthActive;
        const switchBlocked = hotSwitchEnabled
          ? !account.localProxyCompatible
          : !account.directSwitchCompatible;
        const switchBlockedReason = hotSwitchEnabled
          ? t("providers.proxy.agentIdentityUnsupported")
          : t("providers.proxy.agentIdentityProxyOnly");
        return (
          <Space size={4} className="table-actions">
            {!concurrentRoutingActive && (
              <Tooltip title={!account.active && switchBlocked ? switchBlockedReason : undefined}>
                <span>
                  {account.active ? (
                    <Popconfirm title={t("table.deactivateConfirmTitle")}
                      description={<span>{t("table.deactivateConfirmDescription")}</span>}
                      okText={t("table.deactivate")} cancelText={t("table.deactivateCancel")}
                      okButtonProps={{ danger: true }}
                      styles={{ root: { maxWidth: 400 } }}
                      onConfirm={() => onDeactivate(account.id)}>
                      <Button danger size="small" loading={waiting}>
                        {t("table.deactivate")}
                      </Button>
                    </Popconfirm>
                  ) : (
                    <Button size="small" type="primary" disabled={switchBlocked}
                      loading={waiting} onClick={() => onSwitch(account.id)}>
                      {t("table.switch")}
                    </Button>
                  )}
                </span>
              </Tooltip>
            )}
            {account.official && accountSource(account) === "codex" && (
              <Tooltip title={t("providers.fingerprint.action")}>
                <Button size="small" className="table-icon-button" aria-label={t("providers.fingerprint.action")}
                  icon={<Fingerprint size={16} />} onClick={(event) => {
                    event.stopPropagation();
                    onOpenFingerprint(account);
                  }} />
              </Tooltip>
            )}
            <Dropdown trigger={["click"]} placement="bottomRight"
              open={tableActionMenuAccountId === account.id}
              onOpenChange={(open) => setTableActionMenuAccountId(open ? account.id : null)}
              dropdownRender={() => (
                <div className="account-action-menu" onClick={(event) => event.stopPropagation()}>
                  {hotSwitchEnabled && (
                    <Tooltip placement="left" classNames={{ root: "openai-auth-action-tooltip" }} title={(
                      <div className="openai-auth-action-tooltip-content">
                        <p>{t("providers.proxy.openaiAuthAccountTooltipRemote")}</p>
                        <p>{t("providers.proxy.openaiAuthAccountTooltipCapabilities")}</p>
                        {officialAuthUnsupported && (
                          <p className="warning">{t("providers.error.openaiAuthAccountOAuthRequired")}</p>
                        )}
                      </div>
                    )}>
                      <button type="button" className={officialAuthActive ? "destructive" : undefined}
                        disabled={openaiAuthBusy || officialAuthUnsupported}
                        onClick={() => {
                          setTableActionMenuAccountId(null);
                          requestOpenaiAuthAccountChange(officialAuthActive ? null : account.id);
                        }}>
                        {officialAuthActive ? <LogOut size={14} /> : <LogIn size={14} />}
                        {t(officialAuthActive
                          ? "providers.proxy.deactivateOpenaiAuthAccount"
                          : "providers.proxy.activateOpenaiAuthAccount")}
                      </button>
                    </Tooltip>
                  )}
                  <Popconfirm title={t("table.useResetCreditConfirmTitle")}
                    description={<span className="reset-credit-confirm-description">{t("table.useResetCreditConfirmDescription")}</span>}
                    okText={t("table.useResetCreditOk")} cancelText={t("table.cancel")}
                    classNames={{ root: "reset-credit-popconfirm" }}
                    styles={{ root: { width: 320, maxWidth: "calc(100vw - 32px)" } }}
                    disabled={waiting || resetWaiting}
                    onConfirm={() => {
                      setTableActionMenuAccountId(null);
                      onUseResetCredit(account.id);
                    }}>
                    <button type="button" disabled={waiting || resetWaiting}>
                      <CalendarClock size={14} />
                      {resetWaiting ? t("table.resetCreditsRefreshing") : t("table.useResetCredit")}
                    </button>
                  </Popconfirm>
                  <button type="button" disabled={waiting} onClick={() => {
                    setTableActionMenuAccountId(null);
                    onRefresh(account.id);
                  }}>
                    <RefreshCw size={14} />
                    {t("table.refreshUsage")}
                  </button>
                  <button type="button" onClick={() => {
                    setTableActionMenuAccountId(null);
                    onCopyAuthJson(account.id);
                  }}>
                    <Copy size={14} />
                    {t("table.copyAuthJson")}
                  </button>
                  {hotSwitchEnabled && (
                    <Tooltip title={t("table.autoSwitchTooltip")} placement="left">
                      <button type="button"
                        disabled={autoSwitchBusyAccountId !== null || bulkEnableBusy || bulkDisableBusy}
                        onClick={() => {
                          setTableActionMenuAccountId(null);
                          onAutoSwitchEnabledChange(account.id, !account.autoSwitchEnabled);
                        }}>
                        {account.autoSwitchEnabled ? <ToggleLeft size={14} /> : <ToggleRight size={14} />}
                        {account.autoSwitchEnabled ? t("table.disableAutoSwitch") : t("table.enableAutoSwitch")}
                      </button>
                    </Tooltip>
                  )}
                  <div className="account-action-menu-divider" />
                  <Popconfirm title={t("table.deleteConfirmTitle")} description={t("table.deleteConfirmDescription")}
                    okText={t("table.delete")} cancelText={t("table.cancel")} okButtonProps={{ danger: true }}
                    disabled={account.active}
                    onConfirm={() => {
                      setTableActionMenuAccountId(null);
                      onDelete(account.id);
                    }}>
                    <button type="button" className="destructive" disabled={account.active}
                      title={account.active ? t("table.activeDeleteTooltip") : undefined}>
                      <Trash2 size={14} />
                      {t("table.delete")}
                    </button>
                  </Popconfirm>
                </div>
              )}>
              <Tooltip title={t("table.moreActions")}>
                <Button size="small" className="table-icon-button" aria-label={t("table.moreActions")}
                  icon={<MoreHorizontal size={16} />} />
              </Tooltip>
            </Dropdown>
          </Space>
        );
      },
    },
  ];
  const hiddenColumnSet = new Set(hiddenColumns);
  const baseColumnSettings: { key: AccountTableColumnKey; label: string }[] = [
    { key: "account", label: t("table.account") },
    { key: "source", label: uiText("client.officialAccounts.source") },
    { key: "group", label: t("accounts.group.column") },
    { key: "fiveHours", label: t("table.fiveHours") },
    { key: "oneWeek", label: t("table.oneWeek") },
    { key: "credits", label: t("table.credits") },
    { key: "tokenTotals", label: t("table.tokenTotals") },
    { key: "estimatedCost", label: t("table.estimatedTokenCost") },
    { key: "availableQuota", label: officialUsageLabels(language, tokenCostDisplay.unit).remaining },
    ...(customPriorityActive
      ? [{ key: "autoSwitchPriority" as const, label: t("table.autoSwitchPriority") }]
      : []),
    ...(customThresholdActive
      ? [{ key: "autoSwitchThreshold" as const, label: t("table.autoSwitchThreshold") }]
      : []),
    { key: "actions", label: t("table.actions") },
  ];
  const columnLabels = new Map(baseColumnSettings.map(({ key, label }) => [key, label]));
  const availableColumnKeys = new Set(baseColumnSettings.map(({ key }) => key));
  const columnSettings: { key: AccountTableColumnKey; label: string }[] = [
    { key: "account", label: columnLabels.get("account") ?? t("table.account") },
    ...columnOrder
      .filter((key) => availableColumnKeys.has(key))
      .map((key) => ({ key, label: columnLabels.get(key) ?? key })),
    { key: "actions", label: columnLabels.get("actions") ?? t("table.actions") },
  ];
  const columnsByKey = new Map(
    columns
      .filter((column) => isAccountTableColumnKey(column.key))
      .map((column) => [column.key as AccountTableColumnKey, column]),
  );
  const orderedColumns = [
    ...columns.filter((column) => !isAccountTableColumnKey(column.key)),
    ...columnSettings
      .map(({ key }) => columnsByKey.get(key))
      .filter((column): column is NonNullable<typeof column> => column != null),
  ];
  const visibleColumns = orderedColumns.filter((column) =>
    !isAccountTableColumnKey(column.key) || !hiddenColumnSet.has(column.key));
  const visibleConfigurableColumnCount = columnSettings
    .filter(({ key }) => !hiddenColumnSet.has(key)).length;
  const tableScrollX = 68 + visibleColumns.reduce(
    (total, column) => total + (typeof column.width === "number" ? column.width : 0),
    0,
  );
  const setColumnVisible = (key: AccountTableColumnKey, visible: boolean) => {
    if (key === "group") window.localStorage.setItem(GROUP_COLUMN_PREFERENCE_STORAGE_KEY, "true");
    setHiddenColumns((current) => {
      if (!visible && !current.includes(key) && visibleConfigurableColumnCount <= 1) return current;
      const next = visible
        ? current.filter((column) => column !== key)
        : [...new Set([...current, key])];
      persistHiddenColumns(next);
      return next;
    });
  };

  const reorderColumn = (
    source: ReorderableAccountTableColumnKey,
    target: ReorderableAccountTableColumnKey,
  ) => {
    if (source === target) return;
    setColumnOrder((current) => {
      const sourceIndex = current.indexOf(source);
      const targetIndex = current.indexOf(target);
      if (sourceIndex < 0 || targetIndex < 0) return current;
      const next = current.filter((key) => key !== source);
      next.splice(next.indexOf(target), 0, source);
      persistColumnOrder(next);
      return next;
    });
  };

  const moveColumn = (key: ReorderableAccountTableColumnKey, offset: number) => {
    setColumnOrder((current) => {
      const sourceIndex = current.indexOf(key);
      const targetIndex = Math.max(0, Math.min(current.length - 1, sourceIndex + offset));
      if (sourceIndex < 0 || sourceIndex === targetIndex) return current;
      const next = [...current];
      next.splice(sourceIndex, 1);
      next.splice(targetIndex, 0, key);
      persistColumnOrder(next);
      return next;
    });
  };

  const tableContextAccount = contextMenu
    ? tableRows.find((account) => account.id === contextMenu.accountId) ?? null
    : null;
  const tableContextMenu = tableContextAccount && contextMenu ? (() => {
    const account = tableContextAccount;
    if (isAntigravityRow(account)) return <div ref={contextMenuRef} className="context-menu account-row-context-menu"
      style={{ left: contextMenu.x, top: contextMenu.y }}>
      {antigravityActions(account, () => setContextMenu(null))}
    </div>;
    if (account.accountSource === "claudeCode") return <div ref={contextMenuRef}
      className="context-menu account-row-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }}>
      <ClaudeAccountActions account={account} busy={busyAccountId === account.id}
        onSwitch={onSwitch} onDeactivate={onDeactivate} onRefresh={onRefresh} onDelete={onDelete} t={t} />
    </div>;
    const waiting = busyAccountId === account.id;
    const resetWaiting = resetCreditBusyAccountId === account.id;
    const switchBlocked = hotSwitchEnabled
      ? !account.localProxyCompatible
      : !account.directSwitchCompatible;
    const switchBlockedReason = hotSwitchEnabled
      ? t("providers.proxy.agentIdentityUnsupported")
      : t("providers.proxy.agentIdentityProxyOnly");
    const officialAuthActive = openaiAuthAccountId === account.id;
    const officialAuthUnsupported = Boolean(account.agentIdentity) && !officialAuthActive;

    return (
      <div ref={contextMenuRef} className="context-menu account-row-context-menu"
        style={{ left: contextMenu.x, top: contextMenu.y }}
        onClick={(event) => event.stopPropagation()}>
        {!concurrentRoutingActive && (
          <Tooltip title={!account.active && switchBlocked ? switchBlockedReason : undefined} placement="left">
            {account.active ? (
              <Popconfirm title={t("table.deactivateConfirmTitle")}
                description={<span>{t("table.deactivateConfirmDescription")}</span>}
                okText={t("table.deactivate")} cancelText={t("table.deactivateCancel")}
                okButtonProps={{ danger: true }} styles={{ root: { maxWidth: 400 } }}
                onConfirm={() => {
                  setContextMenu(null);
                  onDeactivate(account.id);
                }}>
                <button type="button" className="destructive" disabled={waiting}>
                  <AccountUseActionIcon active />
                  {t("table.deactivate")}
                </button>
              </Popconfirm>
            ) : (
              <button type="button" disabled={switchBlocked || waiting}
                onClick={() => {
                  setContextMenu(null);
                  onSwitch(account.id);
                }}>
                <AccountUseActionIcon active={false} />
                {t("table.switch")}
              </button>
            )}
          </Tooltip>
        )}
        {hotSwitchEnabled && (
          <Tooltip placement="left" classNames={{ root: "openai-auth-action-tooltip" }} title={(
            <div className="openai-auth-action-tooltip-content">
              <p>{t("providers.proxy.openaiAuthAccountTooltipRemote")}</p>
              <p>{t("providers.proxy.openaiAuthAccountTooltipCapabilities")}</p>
              {officialAuthUnsupported && (
                <p className="warning">{t("providers.error.openaiAuthAccountOAuthRequired")}</p>
              )}
            </div>
          )}>
            <button type="button" className={officialAuthActive ? "destructive" : undefined}
              disabled={openaiAuthBusy || officialAuthUnsupported}
              onClick={() => {
                setContextMenu(null);
                requestOpenaiAuthAccountChange(officialAuthActive ? null : account.id);
              }}>
              {officialAuthActive ? <LogOut size={14} /> : <LogIn size={14} />}
              {t(officialAuthActive
                ? "providers.proxy.deactivateOpenaiAuthAccount"
                : "providers.proxy.activateOpenaiAuthAccount")}
            </button>
          </Tooltip>
        )}
        {hotSwitchEnabled && (
          <Tooltip title={t("table.autoSwitchTooltip")} placement="left">
            <button type="button"
              disabled={autoSwitchBusyAccountId !== null || bulkEnableBusy || bulkDisableBusy}
              onClick={() => {
                setContextMenu(null);
                onAutoSwitchEnabledChange(account.id, !account.autoSwitchEnabled);
              }}>
              {account.autoSwitchEnabled ? <ToggleLeft size={14} /> : <ToggleRight size={14} />}
              {account.autoSwitchEnabled ? t("table.disableAutoSwitch") : t("table.enableAutoSwitch")}
            </button>
          </Tooltip>
        )}
        <div className="context-menu-divider" />
        <Popconfirm title={t("table.useResetCreditConfirmTitle")}
          description={<span className="reset-credit-confirm-description">{t("table.useResetCreditConfirmDescription")}</span>}
          okText={t("table.useResetCreditOk")} cancelText={t("table.cancel")}
          classNames={{ root: "reset-credit-popconfirm" }}
          styles={{ root: { width: 320, maxWidth: "calc(100vw - 32px)" } }}
          disabled={waiting || resetWaiting}
          onConfirm={() => {
            setContextMenu(null);
            onUseResetCredit(account.id);
          }}>
          <button type="button" disabled={waiting || resetWaiting}>
            <CalendarClock size={14} />
            {resetWaiting ? t("table.resetCreditsRefreshing") : t("table.useResetCredit")}
          </button>
        </Popconfirm>
        <button type="button" onClick={() => {
          setContextMenu(null);
          setResetCreditsAccount(account);
          onLoadResetCredits(account.id);
        }}>
          <CalendarClock size={14} />
          {t("table.viewResetCredits")}
        </button>
        <button type="button" disabled={waiting} onClick={() => {
          setContextMenu(null);
          onRefresh(account.id);
        }}>
          <RefreshCw size={14} />
          {t("table.refreshUsage")}
        </button>
        <button type="button" onClick={() => {
          setContextMenu(null);
          onCopyAuthJson(account.id);
        }}>
          <Copy size={14} />
          {t("table.copyAuthJson")}
        </button>
        <button type="button" disabled={!canEditAccountMetadata(account)}
          title={!canEditAccountMetadata(account) ? t("table.officialMetadataReadOnly") : undefined}
          onClick={() => {
          setContextMenu(null);
          openAccountDetails(account);
        }}>
          <Pencil size={14} />
          {t("table.editNoteAndExpiry")}
        </button>
        <div className="context-menu-divider" />
        <Popconfirm title={t("table.deleteConfirmTitle")} description={t("table.deleteConfirmDescription")}
          okText={t("table.delete")} cancelText={t("table.cancel")} okButtonProps={{ danger: true }}
          disabled={account.active}
          onConfirm={() => {
            setContextMenu(null);
            onDelete(account.id);
          }}>
          <button type="button" className="destructive" disabled={account.active}
            title={account.active ? t("table.activeDeleteTooltip") : undefined}>
            <Trash2 size={14} />
            {t("table.delete")}
          </button>
        </Popconfirm>
      </div>
    );
  })() : null;

  const accountToolbarSummary = (
    <div className="account-table-toolbar-summary">
      <span>
        {t("table.currentAccountLabel")}{language === "zh" ? "：" : ": "}
        <Select size="small" className="account-summary-select" value={currentAccount?.id}
          popupMatchSelectWidth={managedAccounts.length ? 290 : undefined}
          data-managed={activeManaged ? "true" : undefined}
          allowClear showSearch optionFilterProp="label" title={privacyMode ? undefined : currentAccount?.email}
          options={accountSelectOptions} loading={switchingAccount}
          disabled={switchingAccount || !accountSelectOptions.length}
          aria-label={t("table.currentAccountLabel")}
          onChange={changeCurrentAccount} />
      </span>
      <Tooltip title={t(modelContextWindow.error
        ? "table.modelContextWindowSaveError" : "table.modelContextWindowTooltip")}
        styles={{ root: { maxWidth: 400 } }}>
        <span className="model-context-window-control">
          <span>{t("table.modelContextGlobal")}</span>
          <OfficialContextSettings models={modelContextWindow.models}
            defaultValuesK={modelContextWindow.defaultValuesK}
            valuesK={modelContextWindow.modelValuesK} saving={modelContextWindow.saving}
            onSave={modelContextWindow.saveModelValueK} onChange={modelContextWindow.updateModelValueK}
            onClear={modelContextWindow.clearModelValue} t={t} />
        </span>
      </Tooltip>
      {proxySpeedControl}
    </div>
  );
  const concurrentRoutingControl = <ConcurrentRoutingControl busy={concurrentAccountRoutingBusy}
    enabled={concurrentAccountRoutingEnabled} groups={groups} hotSwitchEnabled={hotSwitchEnabled}
    selectedGroup={concurrentAccountGroup} onChange={onConcurrentAccountRoutingChange} t={t} />;
  const batchConsumeControl = (
    <Popconfirm title={t("table.batchConsumeQuotaConfirmTitle", {
      count: consumableSelectedAccountIds.length,
    })} okText={t("table.batchConsumeQuotaOk")} cancelText={t("table.cancel")}
      onOpenChange={setBulkConsumeQuotaConfirmOpen}
      disabled={!consumableSelectedAccountIds.length || bulkConsumeQuotaBusy
        || bulkDeleteBusy || bulkEnableBusy || bulkDisableBusy
        || autoSwitchBusyAccountId !== null}
      onConfirm={async () => {
        const ids = [...consumableSelectedAccountIds];
        setBulkConsumeQuotaBusy(true);
        try {
          await onConsumeQuotaMany(ids);
        } finally {
          setBulkConsumeQuotaBusy(false);
        }
      }}>
      <Tooltip title={bulkConsumeQuotaConfirmOpen ? null : t("table.batchConsumeQuotaTooltip")}>
        <Button size="small" icon={<Gauge size={14} />} loading={bulkConsumeQuotaBusy}
          disabled={!consumableSelectedAccountIds.length || bulkDeleteBusy
            || bulkEnableBusy || bulkDisableBusy || autoSwitchBusyAccountId !== null}>
          {t("table.batchConsumeQuota")}
        </Button>
      </Tooltip>
    </Popconfirm>
  );

  if (displayMode === "cards") return <>
    {cardTopbarHost && createPortal(
      <div className="account-card-heading-controls">
        {accountToolbarSummary}
        {concurrentRoutingControl}
        {batchConsumeControl}
      </div>,
      cardTopbarHost,
    )}
    <div className={`${styles.styleScope} account-card-grid`}>
      {orderedAccounts.map((account) => {
        if (isAntigravityRow(account) || account.accountSource === "claudeCode") return <article key={account.id}
          data-account-id={account.id} {...accountGestures}
          onContextMenu={event => { event.preventDefault(); setContextMenu({ accountId: account.id,
            ...contextMenuPosition(event, ACCOUNT_CONTEXT_MENU_HEIGHT.directSwitch) }); }}
          className={`account-card claude-account-card${account.active
            ? " active" : ""}`}>
          <header className="account-head">
            <div className="account-card-avatar">
              <AccountAvatar email={account.email} disabled={false} officialAuthActive={false}
                busy={false} variant="card" onClearOfficialAuth={() => undefined} t={t} />
            </div>
            <div className="identity"><div className="identity-line">
              <CopyableAccountEmail email={account.email}
                displayEmail={privacyMode ? maskAccountEmail(account.email) : account.email} t={t} />
              <Tag>{accountSourceLabel(account)}</Tag><Tag>{account.plan}</Tag>
            </div>{!isAntigravityRow(account) && <AccountNoteEditButton account={account}
              hideAccountNotes={hideAccountNotes}
              onEdit={() => openAccountDetails(account)} t={t} />}</div>
          </header>
          {isAntigravityRow(account) && <div className="account-card-usage">
            <AntigravityUsageDetails usage={account.quota} includeWindows />
          </div>}
          {account.usage?.error && <div className="account-card-usage">
            {formatRemoteError(language, account.usage.error)}</div>}
          <footer className="account-card-actions">
            {isAntigravityRow(account) ? antigravityActions(account) : <ClaudeAccountActions account={account}
              busy={busyAccountId === account.id} onSwitch={onSwitch} onDeactivate={onDeactivate}
              onRefresh={onRefresh} onDelete={onDelete} t={t} />}
            {!isAntigravityRow(account) && <UsageRefreshAge fetchedAt={account.usage.fetchedAt} t={t} />}
          </footer>
        </article>;
        const waiting = busyAccountId === account.id;
        const isDisabled = isAccountDisabled(account, hotSwitchEnabled);
        const cardTokenUsage = usageForAccount(account);
        const switchBlocked = hotSwitchEnabled
          ? !account.localProxyCompatible
          : !account.directSwitchCompatible;
        const switchBlockedReason = hotSwitchEnabled
          ? t("providers.proxy.agentIdentityUnsupported")
          : t("providers.proxy.agentIdentityProxyOnly");
        return (
          <article key={account.id} data-account-id={account.id} {...accountGestures} className={[
            "account-card",
            isAccountHighlighted(
              account,
              concurrentRoutingActive,
              concurrentAccountGroup,
              customThresholdActive ? Math.max(account.autoSwitchThreshold, globalAutoSwitchThreshold) : null,
            ) ? "active" : "",
            isDisabled ? "account-alert-card" : "",
          ].filter(Boolean).join(" ")}
            title={switchBlocked ? switchBlockedReason : undefined}
            aria-disabled={switchBlocked}
            onClick={(event) => handleAccountAreaClick(event, account)}
            onContextMenu={(event) => {
              event.preventDefault();
              setContextMenu({
                accountId: account.id,
                ...contextMenuPosition(event, hotSwitchEnabled
                  ? ACCOUNT_CONTEXT_MENU_HEIGHT.hotSwitch
                  : ACCOUNT_CONTEXT_MENU_HEIGHT.directSwitch),
              });
            }}>
            <header className="account-head">
              <div className="account-card-avatar">
                <AccountAvatar email={account.email} disabled={isDisabled}
                  officialAuthActive={openaiAuthAccountId === account.id} busy={openaiAuthBusy} variant="card"
                  onClearOfficialAuth={() => requestOpenaiAuthAccountChange(null)} t={t} />
                {isDisabled && <span className="account-card-disabled-label">
                  {accountCardLabels(language).disabled}
                </span>}
              </div>
              <div className="identity">
                <div className="identity-line">
                  <Tag>{accountSourceLabel(account)}</Tag>
                  <CopyableAccountEmail email={account.email}
                    displayEmail={privacyMode ? maskAccountEmail(account.email) : account.email} t={t} />
                  <AccountResetCreditCount count={resetCreditsCount(resetCredits[account.id])}
                    language={language} />
                  <Tooltip title={account.accountId ? t("table.workspace", { id: account.accountId }) : t("table.personal")}>
                    <Tag className={`plan-tag${account.plan?.toLowerCase() === "free" ? " free-plan" : ""}`}>
                      {account.plan || "ChatGPT"}
                    </Tag>
                  </Tooltip>
                  {account.official && <Tag className="official-account-tag">{t("table.official")}</Tag>}
                </div>
                <AccountNoteEditButton account={account} hideAccountNotes={hideAccountNotes}
                  onEdit={() => openAccountDetails(account)} t={t} />
                <div className="plan-line">
                  {accountExpirationDate(account.expiresAt, account.usage.apiExpiresAt) && (
                    <span>{t("table.expiresAt", {
                      date: accountExpirationDate(account.expiresAt, account.usage.apiExpiresAt) ?? "",
                    })}</span>
                  )}
                  {shouldShowUsageError(account.usage.error, showUsageNetworkErrors)
                    && <Tooltip title={formatRemoteError(language, account.usage.error)}>
                      <Tag color="error" className="account-error-tag" icon={<CircleHelp size={12} aria-hidden="true" />}>
                        {t("table.error")}
                      </Tag>
                    </Tooltip>}
                </div>
              </div>
              <div className="card-header-actions">
                {account.official && accountSource(account) === "codex" && (
                  <Tooltip title={t("providers.fingerprint.action")}>
                    <Button size="small" className="table-icon-button" aria-label={t("providers.fingerprint.action")}
                      icon={<Fingerprint size={19} />} onClick={(event) => {
                        event.stopPropagation();
                        onOpenFingerprint(account);
                      }} />
                  </Tooltip>
                )}
                <Tooltip title={t("table.refreshUsage")}><Button size="small" className="table-icon-button" loading={waiting}
                  aria-label={t("table.refreshUsage")}
                  icon={<RefreshCw size={19} />} onClick={() => onRefresh(account.id)} /></Tooltip>
                <UsageRefreshAge fetchedAt={account.usage.fetchedAt} t={t} />
              </div>
            </header>
            <AccountCardAutoSwitchSettings account={account} t={t}
              priorityEnabled={customPriorityActive} thresholdEnabled={customThresholdActive}
              priorityBusy={autoSwitchPriorityBusyAccountId !== null}
              thresholdBusy={autoSwitchThresholdBusyAccountId !== null}
              onPrioritySave={onAutoSwitchPriorityChange} onThresholdSave={onAutoSwitchThresholdChange} />
            <div className="account-card-usage">
              <section>
                <UsageMeter window={account.usage.primary} resetWindow="oneWeek"
                  fetchedAt={account.usage.fetchedAt} variant="card"
                  cardLabel={t("usage.primaryMarker")} cardLabelSuffix={t("usage.unit")}
                  language={language} t={t} />
              </section>
              <section>
                <UsageMeter window={account.usage.secondary} resetWindow="oneWeek"
                  variant="card" cardLabel={t("usage.secondaryMarker")} cardLabelSuffix={t("usage.unit")}
                  language={language} t={t} />
              </section>
            </div>
            <AccountCardFooter usage={cardTokenUsage} display={tokenCostDisplay} language={language} t={t} />
          </article>
        );
      })}
    </div>
    {tableContextMenu}
    {editingAccount && <AccountNoteModal key={editingAccount.id} account={editingAccount}
      loading={loadingAccountDetailsId === editingAccount.id}
      onClose={() => setEditingAccount(null)}
      onSave={(details) => onSaveNote(editingAccount.id, details)} t={t} />}
    {resetCreditsAccount && <ResetCreditsModal state={resetCredits[resetCreditsAccount.id]} onClose={() => setResetCreditsAccount(null)}
      onRetry={() => onLoadResetCredits(resetCreditsAccount.id, true)} language={language} t={t} />}
  </>;

  return <>
    <div ref={tableWrapRef} className={`${styles.styleScope} account-table-wrap`}>
      <div className="account-table-toolbar">
        {accountToolbarSummary}
        {concurrentRoutingControl}
        {batchConsumeControl}
        <Popconfirm title={t("table.batchDeleteConfirmTitle", { count: deletableSelectedAccountIds.length })}
          description={t("table.batchDeleteConfirmDescription")}
          okText={t("table.delete")} cancelText={t("table.cancel")} okButtonProps={{ danger: true }}
          disabled={!deletableSelectedAccountIds.length || bulkConsumeQuotaBusy
            || bulkDeleteBusy || bulkEnableBusy || bulkDisableBusy}
          onConfirm={async () => {
            const ids = [...deletableSelectedAccountIds];
            setBulkDeleteBusy(true);
            try {
              const deletedIds = await onDeleteMany(ids);
              const deletedIdSet = new Set(deletedIds);
              setSelectedAccountIds((current) => current.filter((id) => !deletedIdSet.has(id)));
            } finally {
              setBulkDeleteBusy(false);
            }
          }}>
          <Button danger size="small" icon={<Trash2 size={14} />} loading={bulkDeleteBusy}
            disabled={!deletableSelectedAccountIds.length || bulkConsumeQuotaBusy
              || bulkEnableBusy || bulkDisableBusy}>
            {t("table.batchDelete", { count: deletableSelectedAccountIds.length })}
          </Button>
        </Popconfirm>
        {hotSwitchEnabled && (
          <Button type="primary" size="small" icon={<ToggleRight size={14} />} loading={bulkEnableBusy}
            disabled={!enableableSelectedAccountIds.length || bulkConsumeQuotaBusy
              || bulkDeleteBusy || bulkDisableBusy
              || autoSwitchBusyAccountId !== null}
            onClick={async () => {
              const ids = [...enableableSelectedAccountIds];
              setBulkEnableBusy(true);
              try {
                await onEnableMany(ids);
              } finally {
                setBulkEnableBusy(false);
              }
            }}>
            {t("table.batchEnable", { count: enableableSelectedAccountIds.length })}
          </Button>
        )}
        {hotSwitchEnabled && (
          <Button size="small" icon={<ToggleLeft size={14} />} loading={bulkDisableBusy}
            disabled={!disableableSelectedAccountIds.length || bulkConsumeQuotaBusy
              || bulkDeleteBusy || bulkEnableBusy
              || autoSwitchBusyAccountId !== null}
            onClick={async () => {
              const ids = [...disableableSelectedAccountIds];
              setBulkDisableBusy(true);
              try {
                await onDisableMany(ids);
              } finally {
                setBulkDisableBusy(false);
              }
            }}>
            {t("table.batchDisable", { count: disableableSelectedAccountIds.length })}
          </Button>
        )}
        <Dropdown trigger={["click"]} placement="bottomRight"
          dropdownRender={() => (
            <div className="account-column-settings" onClick={(event) => event.stopPropagation()}>
              <strong>{t("table.columnSettings")}</strong>
              <div className="account-column-settings-list">
                {columnSettings.map(({ key, label }) => {
                  const checked = !hiddenColumnSet.has(key);
                  const reorderable = isReorderableAccountTableColumnKey(key);
                  return (
                    <div key={key}
                      data-account-table-column-key={key}
                      className={[
                        "account-column-setting-item",
                        draggedColumn === key ? "is-dragging" : "",
                        dragTargetColumn === key ? "is-drag-target" : "",
                      ].filter(Boolean).join(" ")}>
                      {reorderable ? (
                        <span className="account-column-drag-handle" role="button" tabIndex={0}
                          title={t("table.columnOrderDrag", { column: label })}
                          aria-label={t("table.columnOrderDrag", { column: label })}
                          onPointerDown={(event) => {
                            if (event.button !== 0) return;
                            event.preventDefault();
                            event.currentTarget.setPointerCapture(event.pointerId);
                            draggedColumnRef.current = key;
                            setDraggedColumn(key);
                          }}
                          onPointerMove={(event) => {
                            if (!draggedColumnRef.current) return;
                            const item = document.elementFromPoint(event.clientX, event.clientY)
                              ?.closest<HTMLElement>("[data-account-table-column-key]");
                            const target = item?.dataset.accountTableColumnKey;
                            setDragTargetColumn(
                              isReorderableAccountTableColumnKey(target) ? target : null,
                            );
                          }}
                          onPointerUp={(event) => {
                            const source = draggedColumnRef.current;
                            const item = document.elementFromPoint(event.clientX, event.clientY)
                              ?.closest<HTMLElement>("[data-account-table-column-key]");
                            const target = item?.dataset.accountTableColumnKey;
                            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                              event.currentTarget.releasePointerCapture(event.pointerId);
                            }
                            draggedColumnRef.current = null;
                            setDraggedColumn(null);
                            setDragTargetColumn(null);
                            if (source && isReorderableAccountTableColumnKey(target)) {
                              reorderColumn(source, target);
                            }
                          }}
                          onPointerCancel={() => {
                            draggedColumnRef.current = null;
                            setDraggedColumn(null);
                            setDragTargetColumn(null);
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                            event.preventDefault();
                            moveColumn(key, event.key === "ArrowUp" ? -1 : 1);
                          }}>
                          <GripVertical size={14} aria-hidden="true" />
                        </span>
                      ) : (
                        <Tooltip title={t(key === "account"
                          ? "table.columnOrderFixedFirst"
                          : "table.columnOrderFixedLast")}>
                          <span className="account-column-fixed-icon">
                            <Lock size={12} aria-hidden="true" />
                          </span>
                        </Tooltip>
                      )}
                      <Checkbox checked={checked}
                        disabled={checked && visibleConfigurableColumnCount <= 1}
                        onChange={(event) => setColumnVisible(key, event.target.checked)}>
                        {label}
                      </Checkbox>
                    </div>
                  );
                })}
              </div>
            </div>
          )}>
          <Tooltip title={t("table.columnSettings")}>
            <Button size="small" className="table-icon-button"
              aria-label={t("table.columnSettings")} icon={<Columns3 size={15} />} />
          </Tooltip>
        </Dropdown>
      </div>
      <Table rowKey="id" size="small" tableLayout="fixed" columns={visibleColumns} dataSource={orderedAccounts} pagination={false}
        onChange={handleTableChange}
        rowSelection={{
          fixed: true,
          columnWidth: 36,
          getCheckboxProps: account => ({ disabled: isAntigravityRow(account) }),
          selectedRowKeys: selectedAccountIds,
          onChange: (keys) => setSelectedAccountIds(keys.map(String)),
        }}
        rowClassName={(account) => isAntigravityRow(account) ? (account.active ? "active-row" : "") : [
          canSwitchFromAccountArea(account) ? "account-switchable-row" : "",
          isAccountHighlighted(
            account,
            concurrentRoutingActive,
            concurrentAccountGroup,
            customThresholdActive ? Math.max(account.autoSwitchThreshold, globalAutoSwitchThreshold) : null,
          ) ? "active-row" : "",
          isAccountDisabled(account, hotSwitchEnabled) ? "account-alert-row" : "",
          customThresholdActive && account.usage.primary?.remainingPercent !== undefined
            && account.usage.primary.remainingPercent
              < Math.max(account.autoSwitchThreshold, globalAutoSwitchThreshold)
            ? "account-threshold-row" : "",
        ].filter(Boolean).join(" ")}
        onRow={(account) => ({
          ...accountGestures,
          onClick: (event) => { if (!isAntigravityRow(account)) handleAccountAreaClick(event, account); },
          onContextMenu: (event) => {
            event.preventDefault();
            setTableActionMenuAccountId(null);
            setContextMenu({
              accountId: account.id,
              ...contextMenuPosition(event, hotSwitchEnabled
                ? ACCOUNT_CONTEXT_MENU_HEIGHT.hotSwitch
                : ACCOUNT_CONTEXT_MENU_HEIGHT.directSwitch),
            });
          },
        })}
        expandable={{
          rowExpandable: account => isAntigravityRow(account) ? Boolean(account.quota?.models.length)
            : account.accountSource !== "claudeCode",
          columnWidth: 32,
          fixed: "left",
          expandedRowRender: (account) => isAntigravityRow(account) ? <AntigravityUsageDetails usage={account.quota} />
            : <AccountExpandedPanel account={account}
            resetCredits={resetCredits[account.id]} privacyMode={privacyMode} hideAccountNotes={hideAccountNotes}
            onRefreshResetCredits={() => onLoadResetCredits(account.id, true)} language={language} t={t} />,
          onExpand: (expanded, account) => {
            if (expanded && !isAntigravityRow(account)) void onLoadAccountDetails(account.id);
          },
        }}
        scroll={{ x: tableScrollX, y: tableScrollY }} />
    </div>
    {tableContextMenu}
    {accountOrderOpen && <AccountOrderModal accounts={orderedAccounts} privacyMode={privacyMode}
      hideAccountNotes={hideAccountNotes} language={language} onClose={() => setAccountOrderOpen(false)}
      onSave={saveOrder} />}
    {editingAccount && <AccountNoteModal key={editingAccount.id} account={editingAccount}
      loading={loadingAccountDetailsId === editingAccount.id}
      onClose={() => setEditingAccount(null)}
      onSave={(details) => onSaveNote(editingAccount.id, details)} t={t} />}
    {resetCreditsAccount && <ResetCreditsModal state={resetCredits[resetCreditsAccount.id]} onClose={() => setResetCreditsAccount(null)}
      onRetry={() => onLoadResetCredits(resetCreditsAccount.id, true)} language={language} t={t} />}
  </>;
}
