import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RetainedView } from '../../../../../shared/RetainedView';
import { isDocumentModule, type DocumentModule } from '../../../../../shared/conversation/discoveryDocument';
import { DiscoveryReferenceProvider, isReferencePage } from '../../../../../shared/chat/DiscoveryReferences';
import { HelpAssistant } from "../helpAssistant/HelpAssistant";
import { HostedNotificationCenter } from '../../pages/codexGui/HostedNotificationCenter';
import { Button, ConfigProvider, Dropdown, Modal, theme as antdTheme } from "antd";
import enUS from "antd/locale/en_US";
import zhCN from "antd/locale/zh_CN";
import ruRU from "antd/locale/ru_RU";
import jaJP from "antd/locale/ja_JP";
import {
  CalendarClock, Check, FileSliders, PackageOpen, Palette, PanelLeftClose, PanelLeftOpen,
  Play, Plus, RefreshCw, RotateCcw, ShieldCheck,
} from "lucide-react";
import { openExternalUrl as openUrl } from "../../../../../shared/platform/openExternalUrl";
import { DesktopMailbox, useDesktopMailbox } from '../../pages/mailbox/DesktopMailbox';
import { useInboxUnread } from '../../../../../shared/mailbox/useInboxUnread';
import { BoardsPage } from '../../../../../shared/boards/BoardsPage';
import { NotesPage } from '../../../../../shared/notes/NotesPage';
import { WorkbooksPage } from '../../../../../shared/workbooks/WorkbooksPage';
import { PresentationPage } from '../../../../../shared/presentation/PresentationPage';
import { RecentWorkbooksContext } from '../../../../../shared/workbooks/useWorkbookPreview';
import { maxNoteBytes } from '../../../../../shared/notes/model';
import { useDesktopLibraries } from '../../pages/discovery/useDesktopLibraries';
import { DesktopOpenProvider } from '../../desktopOpen/DesktopOpenProvider';
import { readDroppedFiles, subscribeFileDrop } from '../../pages/codexGui/fileDrop';
import { desktopMapDrop, useDesktopMap } from '../../pages/discovery/useDesktopMap';
import { browserDocument } from '@remoteai/mind-elixir/browser.js';
import mapScriptUrl from '@remoteai/mind-elixir/runtime.js?url';
import { MindMapPage } from '../../../../../shared/mind-map/MindMapPage';
import { findAndroidReleaseAsset } from "../../../../../shared/app-update/androidRelease";
import {
  chooseAndExportDiagnosticLogs,
  copyWebProxyLanApiKey,
  consumeResetCredit,
  DEFAULT_AUTO_DISABLE_STATUS_CODES,
  DEFAULT_CLOUD_BASE_URL,
  fetchCloudCurrencyRates,
  hasLocalBackend,
  isDesktopApp,
  isHostedWebApp,
  launchChatGpt,
  loadAppSettings,
  openManagedFolder,
  queryProviderBalance,
  quitApplication,
  reportAnnouncementClick,
  reportBaseUrlChange,
  reportDeviceActivity,
  reportFirstInstallation,
  restartApplication,
  restartChatGpt,
  showTokenUsageWindow,
  submitFeedback,
  subscribeToCloudSessionExpired,
  subscribeToOpenSettings,
  updateAutoDisableStatusCodes,
  updateNetworkProxy,
  updateProviderGroups,
  updateShowUsageNetworkErrors,
  updateWebProxyListenOnAllInterfaces,
  updateWebProxyPort,
} from "../../api/backend";
import { AboutModal } from "../modals/AboutModal";
import { HelpModal } from "../modals/HelpModal";
import { FeedbackModal } from "../modals/FeedbackModal";
import { TokenUsageHeatmap } from "../TokenUsageHeatmap";
import { TokenUsagePanel } from "../TokenUsagePanel";
import { TotpPage } from "../../pages/TotpPage";
import { AccountBindingDialog } from "../../../../../shared/totp/AccountBindingDialog";
import { useAccountBinding } from "../../../../../shared/totp/useAccountBinding";
import { TotpCloudSyncSwitch } from "../TotpCloudSyncSwitch";
import { LogDiagnosticsPage, type LogDiagnosticsTab } from "../../pages/LogDiagnosticsPage";
import { DownloadsPage } from "../../pages/DownloadsPage";
import { PortMappingsPage } from "../../pages/portMappings/PortMappingsPage";
import { DesktopPorts } from "../../pages/discovery/DesktopPorts";
import { tabletHost } from "../../remoteDesktop/tabletHost";
import { useAndroidHost } from "../../../../../shared/android-display/useAndroidHost";
import { WebhookAlerts } from "../../../../../shared/webhooks/WebhookAlerts";
import { OPEN_INBOX, useWebhookPending } from "../../../../../shared/webhooks/pending";
import { useDesktopWebhookClient } from "../../pages/discovery/useDesktopWebhookClient";
import type { RemoteToolHost } from "../../pages/discovery/ToolHost";
import { DiscoveryPage } from "../../pages/discovery/DiscoveryPage";
import { useDiscoveryPins } from "../../pages/discovery/useDiscoveryPins";
import { tabletDisplayAvailable } from "../../pages/discovery/tools";
import { useSshHosts } from "../../../../../shared/terminal/workspace/useSshHosts";
import { MappingSessions } from "../../pages/portMappings/MappingSessions";
import { DesktopAgent } from "../../pages/discovery/DesktopAgent";
import { useGuiComputers } from "../../pages/codexGui/remote/useGuiComputers";
import { useLocalAgentSetting } from "../../pages/codexGui/remote/useLocalAgentSetting";
import { useBrowserDownloads } from '../../downloads/useBrowserDownloads';
import { LoungePage } from "../../../../../shared/lounge/LoungePage";
import type { LoungeReply } from "../../../../../shared/lounge/reply";
import { useDesktopLounge } from "../../lounge/useDesktopLounge";
import { useLoungeTray } from "../../lounge/useLoungeTray";
import { ExtensionMarketContext } from "../../../../../shared/browser/extensions/market";
import { BookmarkProvider } from "../../../../../shared/browser/bookmarks/context";
import { desktopBrowserVaultKeyStorage } from "../../api/browserVaultKey";
import { BrowserPage } from "../../../../../shared/browser/BrowserPage";
import { BrowserNavigationProvider } from "../../../../../shared/browser/BrowserNavigationProvider";
import { BrowserPdfPreviews } from "../../downloads/BrowserPdfPreviews";
import { nativeBrowserHomeTransport } from '../../api/browserHome';
import { CloudAccountIdentity } from './CloudAccountIdentity';
import { authenticatedDownloadOwner } from "../../downloads/useDesktopDownloads";
import { useSyncDownloadAccount } from "../../../../../shared/conversation/sync/useSyncDownloadAccount";
import { useDesktopMailDownloads } from "../../downloads/useDesktopMailDownloads";
import logDiagnosticsStyles from "../../pages/LogDiagnosticsPage/index.module.less";
import { CloudLoginModal } from "../modals/CloudLoginModal";
import { CloudAccountModal } from "../modals/CloudAccountModal";
import { CloudRecycleBin } from "../CloudRecycleBin";
import { LoginModal } from "../modals/LoginModal";
import { AddOfficialAccountButton } from "../../../../../shared/accounts/AddOfficialAccountButton";
import { ChatGptMenu } from "../../../../../shared/accounts/ChatGptMenu";
import { LOCAL_DOWNLOAD_OWNER } from "../../downloads/localGitDownloads";
import { AntigravityAccountModal } from "../../../../../shared/accounts/AntigravityAccountModal";
import { useAntigravityAccounts } from "../../../../../shared/accounts/useAntigravityAccounts";
import { localAntigravityAccounts } from "../../../../../shared/accounts/localAntigravityAccounts";
import type { OfficialAccountSource } from "../../../../../shared/accounts/source";
import { ClaudeAccountModal } from "../../../../../shared/accounts/ClaudeAccountModal";
import { localClaudeAccounts } from "../../api/claudeLogin";
import { ProxySettingsModal } from "../modals/ProxySettingsModal";
import { UpdateModal } from "../modals/UpdateModal";
import { CcSwitchImportModal } from "../modals/CcSwitchImportModal";
import { MenuSearchModal } from "../MenuSearchModal";
import { ProxyStatusControls } from "./ProxyStatusControls";
import { CodexConnectionControl } from "./CodexConnectionControl";
import { ChatGptUpdateButton } from "./ChatGptUpdateButton";
import { ChatGptUpdateDialog } from "./ChatGptUpdateDialog";
import { InstallerReadyPrompt } from "../../../../../shared/downloads/InstallerReadyPrompt";
import { openDesktopDownload } from "../../downloads/openDownload";
import type { ChatGptUpdate } from "../../downloads/chatGptUpdate";
import { ProxyTopbarActions } from "./ProxyTopbarActions";
import { AnnouncementBanner } from "./AnnouncementBanner";
import { announcementColors } from "./announcementColors";
import { DashboardMenuTools } from "./DashboardMenuTools";
import { DashboardTopbar } from "./DashboardTopbar";
import "./browserWindow.css";
import { ProxyProgressModal } from "./ProxyProgressModal";
import { buildDashboardMenuItems } from "./dashboardMenuItems";
import { DashboardNavigation, isAccountManagementPage, type DashboardPage } from "./DashboardNavigation";
import { useAccountManager } from "../../hooks/useAccountManager";
import { useAppUpdate } from "../../hooks/useAppUpdate";
import { useUsageSubscription } from "../../api/usageSubscription";
import { useAccountAutoRefresh, useAutoRefresh } from "../../hooks/useAutoRefresh";
import { useAccountDisplayMode } from "../../hooks/useAccountDisplayMode";
import { useBubbleResetDisplay } from "../../hooks/useBubbleResetDisplay";
import { useBubbleStyle } from "../../hooks/useBubbleStyle";
import { useCloudAuth } from "../../hooks/useCloudAuth";
import { useCloudContent, useCloudContentLifecycle } from "../../hooks/useCloudContent";
import { useCloudUpdates } from '../../hooks/useCloudUpdates';
import { useCloseToTray } from "../../hooks/useCloseToTray";
import { useThirdPartyAppIntegration } from "../../hooks/useThirdPartyAppIntegration";
import { useCcSwitchImport } from "../../hooks/useCcSwitchImport";
import { useCodexHome } from "../../hooks/useCodexHome";
import { useLanguage } from "../../hooks/useLanguage";
import { useLaunchAtStartup } from "../../hooks/useLaunchAtStartup";
import { useNavigationStyle, type NavigationStyle } from "../../hooks/useNavigationStyle";
import { useOfficialModelRefreshNotification } from "../../hooks/useOfficialModelRefreshNotification";
import { useFloatingBubble } from "../../hooks/useFloatingBubble";
import { useProviderManager } from "../../hooks/useProviderManager";
import { usePrivacyMode } from "../../hooks/usePrivacyMode";
import { useResetCredits } from "../../hooks/useResetCredits";
import { useThemeColor } from "../../hooks/useThemeColor";
import { useThemeMode } from "../../hooks/useThemeMode";
import { useTokenUsagePreferences } from "../../hooks/useTokenUsagePreferences";
import { useSseIdleTimeout } from "../../hooks/useSseIdleTimeout";
import { useProxyTransport } from "../../hooks/useProxyTransport";
import { useResponseHeaderTimeout } from "../../hooks/useResponseHeaderTimeout";
import { useUpstream429RetryTimeout } from "../../hooks/useUpstream429RetryTimeout";
import { useToast } from "../../hooks/useToast";
import { useTotpEntries } from "../../hooks/useTotpEntries";
import { loadTokenCostDisplaySettings, refreshTokenCostCurrencyRate } from "../../utils/tokenCost";
import { AccountsPage } from "../../pages/AccountsPage";
import { ThirdPartyAppsPage } from "../../pages/ThirdPartyAppsPage";
import { DreamSkinPage } from "../../pages/DreamSkinPage";
import { ProvidersPage } from "../../pages/ProvidersPage";
import { ModelFingerprintWorkbench } from "../../pages/providers/ModelFingerprintWorkbench";
import {
  officialFingerprintTarget,
  providerFingerprintTarget,
  supportsModelFingerprint,
} from "../../pages/providers/modelFingerprint";
import { SettingsPage } from "../../pages/SettingsPage";
import { SkillsMarketPage } from "../../pages/SkillsMarketPage";
import { CodexThreadsPage } from "../../pages/CodexThreadsPage";
import { WindowControls } from "../WindowControls";
import { GuiWorkspace } from "../../pages/codexGui/GuiWorkspace";
import { CozeTab } from "../../pages/coze/CozeTab";
import cozeStyles from "../../pages/coze/CozePage.module.less";
import { useNotificationNavigation, type ThreadNavigation } from "../../pages/codexGui/useNotificationNavigation";
import { PetGate } from '../../taskPet/PetGate';
import { useGuiTheme } from "../../pages/codexGui/guiTheme";
import { RemoteAssistance } from '../../remoteAssistance/RemoteAssistance';
import { assistanceStore } from '../../remoteAssistance/store';
import codexGuiStyles from "../../../../../shared/conversation/styles.module.less";
import { CODEX_CONFIG_TOPBAR_ID, CodexConfigPage } from "../../pages/CodexConfigPage";
import codexConfigStyles from "../../pages/codexConfig/pageStyles.module.less";
import { SystemPromptPage } from "../../pages/SystemPromptPage";
import { NetworkProxySettingsModal } from "../../pages/settings/NetworkProxySettings";
import { KeyringSetup } from "../../remoteChat/KeyringSetup";
import type { Translate } from "../../i18n";
import { uiText } from "../../../../../shared/localization/uiText";
import { AccountDisplayTabs } from "./AccountDisplayTabs";
import { AccountManagementToolbar } from "./AccountManagementToolbar";
import { RemoteAntigravityAccounts } from "../accounts/RemoteAntigravityAccounts";
import { AccountToolbox } from "./AccountToolbox";
import { AccountImageModelButton } from "./AccountImageModelButton";
import { CodexConfigRepairButton } from "./CodexConfigRepairButton";
import { AccountGroupManager } from "../accounts/AccountGroupManager";
import { changeSharedGroupMembers, sharedGroupNames } from "../../utils/sharedGroups";
import { ExternalProxySpeedButton } from "../accounts/ExternalProxySpeedButton";
import type {
  Account,
  AccountDetailsDraft,
  BubbleResetDisplay,
  BubbleStyle,
  ModelFingerprintTarget,
  NetworkProxySettings,
  Provider,
} from "../../types";

const REPOSITORY_URL = "https://github.com/piperhex/remoteai";
const LATEST_RELEASE_API_URL = "https://api.github.com/repos/piperhex/remoteai/releases/latest";
const APP_LOGO_URL = new URL("../../../src-tauri/icons/128x128.png", import.meta.url).href;
const NATIVE_WINDOW_CONTROLS_ENABLED = isDesktopApp && navigator.userAgent.includes("Windows");
const noteDrop = isDesktopApp ? {
  subscribe: subscribeFileDrop,
  readFiles: (paths: string[]) => readDroppedFiles(paths, maxNoteBytes),
} : undefined;
const MemoAccountsPage = memo(AccountsPage);
const DesktopRemoteDesktopPage = lazy(() => import("../../pages/DesktopRemoteDesktopPage"));
const DesktopTabletDisplayPage = lazy(() => import("../../pages/DesktopTabletDisplayPage"));
const DesktopAndroid = lazy(() => import("../../pages/discovery/DesktopAndroid"));
const DesktopWebhooks = lazy(() => import("../../pages/discovery/DesktopWebhooks"));
const DesktopSshPage = lazy(() => import("../../pages/ssh/DesktopSshPage"));
const MemoThirdPartyAppsPage = memo(ThirdPartyAppsPage);
const MemoDreamSkinPage = memo(DreamSkinPage);
const MemoProvidersPage = memo(ProvidersPage);
const MemoSettingsPage = memo(SettingsPage);
const MemoSkillsMarketPage = memo(SkillsMarketPage);
const MemoCodexThreadsPage = memo(CodexThreadsPage);
const MemoSystemPromptPage = memo(SystemPromptPage);
const PROXY_START_PHASE_KEYS = {
  preparingClient: "providers.proxy.startProgress.preparingClient",
  startingProxy: "providers.proxy.startProgress.startingProxy",
  syncingConversations: "providers.proxy.startProgress.syncingConversations",
  restartingClient: "providers.proxy.startProgress.restartingClient",
  complete: "providers.proxy.startProgress.complete",
  failed: "providers.proxy.startProgress.failed",
} as const;
const PROXY_STOP_PHASE_KEYS = {
  stoppingClient: "providers.proxy.stopProgress.stoppingClient",
  restoringConversations: "providers.proxy.stopProgress.restoringConversations",
  skippingConversations: "providers.proxy.stopProgress.skippingConversations",
  restoringConfiguration: "providers.proxy.stopProgress.restoringConfiguration",
  restartingClient: "providers.proxy.stopProgress.restartingClient",
  complete: "providers.proxy.stopProgress.complete",
  failed: "providers.proxy.stopProgress.failed",
} as const;
const DEFAULT_NETWORK_PROXY: NetworkProxySettings = {
  enabled: false,
  proxyUrl: "",
  proxyPort: null,
};

type SystemMenuAction =
  | "add-account"
  | "import-archive"
  | "export-archive"
  | "open-codex-home"
  | "open-remote-ai-home"
  | "restart-app"
  | "quit-app"
  | `navigation-style-${NavigationStyle}`
  | "accounts"
  | "providers"
  | "codex-gui"
  | "claude-code"
  | "token-usage"
  | "dream-skin"
  | "skills"
  | "codex-config"
  | "coze"
  | "sessions"
  | "proxy-sessions"
  | "log-diagnostics"
  | "discovery"
  | "downloads"
  | "lounge"
  | "browser"
  | "totp"
  | "system-prompts"
  | "settings"
  | "refresh-all"
  | "refresh-reset-credits"
  | "open-token-window"
  | "network-proxy"
  | "start-chatgpt"
  | "restart-chatgpt"
  | "export-logs"
  | "cloud-account"
  | "cloud-sync"
  | "cloud-logout"
  | "notifications"
  | "help"
  | "check-update"
  | "feedback"
  | "repository"
  | "about";

function normalizeHttpUrl(value: string | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

async function refreshProviderBalances(providers: Provider[]) {
  await Promise.allSettled(
    providers
      .filter((provider) => Boolean(provider.balancePlatform))
      .map((provider) => queryProviderBalance(provider.id)),
  );
}

function dashboardEyebrow(page: DashboardPage, t: Translate) {
  if (page === "totp") return "AUTHENTICATOR";
  if (page === "codexConfig") return "CODEX / CONFIGURATION";
  if (page === "providers") return t("topbar.providersEyebrow");
  if (page === "skills") return t("topbar.skillsEyebrow");
  if (page === "sessions") return t("topbar.sessionsEyebrow");
  if (page === "claudeCode") return t("topbar.claudeCodeEyebrow");
  if (page === "systemPrompts") return t("topbar.systemPromptsEyebrow");
  return t("topbar.eyebrow");
}

function dashboardTitle(page: DashboardPage, t: Translate, options: {
  accountCount: number;
  providerCount: number;
}) {
  if (page === "totp") return t("totp.title");
  if (page === "codexConfig") return t("nav.codexConfig");
  if (page === "skills") return t("topbar.skills");
  if (page === "sessions") return t("topbar.sessions");
  if (page === "claudeCode") return t("topbar.claudeCode");
  if (page === "systemPrompts") return t("topbar.systemPrompts");
  if (page === "providers") return t("topbar.providers", { count: options.providerCount });
  return t("topbar.accounts", { count: options.accountCount });
}

export function DashboardApp() {
  const browserDownloadMessages = useBrowserDownloads();
  const [page, setPage] = useState<DashboardPage>("codexGui");
  useEffect(() => {
    if (page === "tablet-display" && !tabletDisplayAvailable) setPage("discovery");
  }, [page]);
  const [downloadsFromNotes, setDownloadsFromNotes] = useState(false);
  useEffect(() => { if (page !== 'downloads') setDownloadsFromNotes(false); }, [page]);
  const [browserReturnPage, setBrowserReturnPage] = useState<'mailbox' | 'lounge' | DocumentModule>();
  useEffect(() => { if (page !== 'browser') setBrowserReturnPage(undefined); }, [page]);
  const [chatGptUpdate, setChatGptUpdate] = useState<ChatGptUpdate | null>(null);
  const discoveryPins = useDiscoveryPins();
  const [cleanupOpen, setCleanupOpen] = useState<boolean | "proxyHistory">(false);
  useEffect(() => {
    if (page !== "settings" && cleanupOpen === "proxyHistory") setCleanupOpen(false);
  }, [page, cleanupOpen]);
  const [browserTabBarHost, setBrowserTabBarHost] = useState<HTMLDivElement | null>(null);
  const threadRequestNumber = useRef(0);
  const [threadRequest, setThreadRequest] = useState<ThreadNavigation>();
  const notificationTarget = useNotificationNavigation(() => setPage("codexGui"), threadRequest);
  const [diagnosticsTab, setDiagnosticsTab] = useState<LogDiagnosticsTab>("errorLogs");
  const openProxySessions = () => {
    setDiagnosticsTab("proxySessions");
    setPage("logDiagnostics");
  };
  const [showLogin, setShowLogin] = useState(false);
  const [loginSource, setLoginSource] = useState<OfficialAccountSource>("codex");
  const [showCloudLogin, setShowCloudLogin] = useState(false);
  const [cloudSessionExpired, setCloudSessionExpired] = useState(false);
  const [showCloudAccount, setShowCloudAccount] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showMenuSearch, setShowMenuSearch] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [showProxySettings, setShowProxySettings] = useState(false);
  const [showNetworkProxy, setShowNetworkProxy] = useState(false);
  const [chatGptOperation, setChatGptOperation] = useState<"start" | "restart" | null>(null);
  const [exportingLogs, setExportingLogs] = useState(false);
  const [resetCreditBusyAccountId, setResetCreditBusyAccountId] = useState<string | null>(null);
  const [refreshingProviderBalances, setRefreshingProviderBalances] = useState(false);
  const [webProxyPort, setWebProxyPort] = useState<number | null>(null);
  const [webProxyListenOnAllInterfaces, setWebProxyListenOnAllInterfaces] = useState(false);
  const [webProxyPortLoading, setWebProxyPortLoading] = useState(false);
  const [networkProxy, setNetworkProxy] = useState(DEFAULT_NETWORK_PROXY);
  const [networkProxyLoading, setNetworkProxyLoading] = useState(false);
  const [autoDisableStatusCodes, setAutoDisableStatusCodes] = useState<number[]>(
    [...DEFAULT_AUTO_DISABLE_STATUS_CODES],
  );
  const [autoDisableStatusCodesLoading, setAutoDisableStatusCodesLoading] = useState(false);
  const [showUsageNetworkErrors, setShowUsageNetworkErrors] = useState(false);
  const [showUsageNetworkErrorsLoading, setShowUsageNetworkErrorsLoading] = useState(false);
  const [showCustomCloudServer, setShowCustomCloudServer] = useState(false);
  const [fingerprintTargets, setFingerprintTargets] = useState<ModelFingerprintTarget[]>([]);
  const [sharedGroups, setSharedGroups] = useState<string[]>([]);
  const cloudSessionPromptedRef = useRef(false);
  const providerBalanceRefreshCountRef = useRef(0);
  useEffect(() => subscribeToOpenSettings(() => setPage("settings")), []);
  const { message: toast, notify } = useToast();
  const { language, setLanguage, t } = useLanguage();
  useOfficialModelRefreshNotification(notify, t);
  const thirdPartyAppIntegration = useThirdPartyAppIntegration(notify, t);
  const cloud = useCloudAuth(notify, t);
  const lounge = useDesktopLounge(cloud.state);
  const downloadOwner = authenticatedDownloadOwner(cloud.state);
  const acceptReference = isReferencePage(page);
  const { notes, boards, workbooks } = useDesktopLibraries(cloud.state,
    lounge.controller.attachments, downloadOwner || LOCAL_DOWNLOAD_OWNER);
  const mindMap = useDesktopMap(cloud.state, lounge.controller.attachments);
  const mailbox = useDesktopMailbox(cloud.state.baseUrl, cloud.state.authenticated ? cloud.state.userId : null);
  const mailUnread = useInboxUnread(mailbox?.client.inboxUnread);
  useCloudUpdates(cloud.state, mailbox?.client.inboxUnread, cloud.load);
  const [loungeMessageTarget, setLoungeMessageTarget] = useState<LoungeReply>();
  const openLoungeFromTray = useCallback((target?: LoungeReply) => {
    setLoungeMessageTarget(target);
    setPage("lounge");
  }, []);
  useLoungeTray(lounge.controller, openLoungeFromTray);
  useEffect(() => {
    if (page !== "lounge") setLoungeMessageTarget(undefined);
  }, [page]);
  useEffect(() => {
    if (!cloud.state.authenticated && !cloud.loading && page === "lounge") setPage("codexGui");
  }, [cloud.state.authenticated, cloud.loading, page]);
  const totpManager = useTotpEntries({
    cloudAuthenticated: cloud.state.authenticated,
    notify,
    t,
  });
  const cloudContent = useCloudContent();
  const {
    announcement, faqs, loadAnnouncement, loadFaqs, loadNotifications,
    markNotificationsSeen, notifications, setNotificationsOpen,
  } = cloudContent;
  const promptCloudRelogin = useCallback((reloadState: boolean) => {
    if (cloudSessionPromptedRef.current) return;
    cloudSessionPromptedRef.current = true;
    setShowCloudAccount(false);
    setCloudSessionExpired(true);
    setShowCloudLogin(true);
    if (reloadState) void cloud.load().catch(() => undefined);
    notify(t("toast.cloudSessionExpired"));
  }, [cloud.load, notify, t]);
  useEffect(
    () => subscribeToCloudSessionExpired(() => promptCloudRelogin(true)),
    [promptCloudRelogin],
  );
  useEffect(() => {
    if (cloud.state.sessionExpired) promptCloudRelogin(false);
  }, [cloud.state.sessionExpired, promptCloudRelogin]);
  useEffect(() => {
    const shouldKeepCopyBehavior = (target: EventTarget | null) => {
      const element = target instanceof HTMLElement ? target : null;
      return Boolean(
        element?.closest("input, textarea, select, [contenteditable='true']")
        || window.getSelection()?.toString(),
      );
    };
    const openMenuSearch = (event: KeyboardEvent) => {
      const wrongModifier = (!event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey;
      if (wrongModifier || event.key.toLocaleLowerCase() !== "c") {
        return;
      }
      if (shouldKeepCopyBehavior(event.target)) return;
      event.preventDefault();
      setShowMenuSearch(true);
    };
    const openMenuSearchFromCopy = (event: ClipboardEvent) => {
      if (shouldKeepCopyBehavior(event.target)) return;
      event.preventDefault();
      setShowMenuSearch(true);
    };
    window.addEventListener("keydown", openMenuSearch);
    window.addEventListener("copy", openMenuSearchFromCopy);
    return () => {
      window.removeEventListener("keydown", openMenuSearch);
      window.removeEventListener("copy", openMenuSearchFromCopy);
    };
  }, []);
  const accountCloudSync = useMemo(() => ({
    pushAll: cloud.pushQuietly,
    pushAccount: cloud.pushAccountQuietly,
    restoreAndPushAccount: cloud.restoreAndPushAccountQuietly,
    deleteAccount: cloud.deleteAccountQuietly,
    pullAccount: cloud.pullAccount,
  }), [
    cloud.deleteAccountQuietly,
    cloud.pushAccountQuietly,
    cloud.pushQuietly,
    cloud.pullAccount,
    cloud.restoreAndPushAccountQuietly,
  ]);
  const providerCloudSync = useMemo(() => ({
    pushProvider: cloud.pushProviderQuietly,
    deleteProvider: cloud.deleteProviderQuietly,
  }), [cloud.deleteProviderQuietly, cloud.pushProviderQuietly]);
  const floatingBubble = useFloatingBubble(notify);
  const launchAtStartup = useLaunchAtStartup(notify);
  const closeToTray = useCloseToTray(notify);
  const bubbleResetDisplay = useBubbleResetDisplay(notify);
  const bubbleStyle = useBubbleStyle(notify);
  const privacyMode = usePrivacyMode(notify);
  const accountDisplayMode = useAccountDisplayMode();
  const navigationStyle = useNavigationStyle();
  const guiTheme = useGuiTheme();
  const themeColor = useThemeColor(notify, page === "codexGui" ? guiTheme.color ?? undefined : undefined);
  const themeMode = useThemeMode(page === "codexGui" && guiTheme.mode !== "inherit" ? guiTheme.mode : undefined);
  const tokenUsagePreferences = useTokenUsagePreferences(notify);
  const sseIdleTimeout = useSseIdleTimeout(notify);
  const proxyTransport = useProxyTransport(notify);
  const responseHeaderTimeout = useResponseHeaderTimeout(notify);
  const upstream429RetryTimeout = useUpstream429RetryTimeout(notify);
  const manager = useAccountManager(notify, t, accountCloudSync);
  const totpBinding = useAccountBinding({
    accounts: manager.accounts,
    entries: totpManager.entries,
    scope: JSON.stringify([cloud.state.baseUrl, cloud.state.userId, cloud.state.userEmail]),
    refresh: id => manager.refreshAccountDetails(id, { requireFresh: true }),
    save: (id, details) => manager.saveAccountNote(id, details, true),
    updateEntry: totpManager.updateEntry,
    onLinked: () => notify(uiText("client.totpBinding.saved")),
  });
  const providerManager = useProviderManager(notify, t, providerCloudSync);
  const openFingerprint = useCallback((target: ModelFingerprintTarget) => {
    setFingerprintTargets(current => current.some(entry => entry.kind === target.kind && entry.id === target.id)
      ? current
      : [...current, target]);
  }, []);
  const openProviderFingerprint = useCallback((provider: Provider) => {
    openFingerprint(providerFingerprintTarget(provider));
  }, [openFingerprint]);
  const openAccountFingerprint = useCallback((account: Account) => {
    openFingerprint(officialFingerprintTarget(account));
  }, [openFingerprint]);
  const fingerprintAvailableTargets = useMemo<ModelFingerprintTarget[]>(() => [
    ...providerManager.providers.filter(supportsModelFingerprint).map(providerFingerprintTarget),
    ...manager.accounts.filter(account => account.official && account.accountSource !== "claudeCode")
      .map(account => officialFingerprintTarget(account)),
  ], [manager.accounts, providerManager.providers]);
  const antigravity = useAntigravityAccounts(localAntigravityAccounts, page === "accounts" && hasLocalBackend,
    providerManager.providers);
  const handleCcSwitchImported = useCallback((provider: Provider) => {
    setPage("providers");
    notify(t("toast.providerImported", { name: provider.name }));
  }, [notify, t]);
  const ccSwitchImport = useCcSwitchImport({
    notify,
    onImported: handleCcSwitchImported,
    t,
  });
  const codexHome = useCodexHome({
    cloudBaseUrl: cloud.state.baseUrl?.trim() || DEFAULT_CLOUD_BASE_URL,
    currentPath: manager.info?.codexHome,
    notify,
    reload: manager.reload,
    t,
  });
  useEffect(() => {
    void loadAppSettings()
      .then((settings) => {
        setWebProxyPort(settings.webProxyPort ?? null);
        setWebProxyListenOnAllInterfaces(settings.webProxyListenOnAllInterfaces ?? false);
        setNetworkProxy(settings.networkProxy ?? DEFAULT_NETWORK_PROXY);
        setAutoDisableStatusCodes(
          settings.autoDisableStatusCodes ?? [...DEFAULT_AUTO_DISABLE_STATUS_CODES],
        );
        setShowUsageNetworkErrors(settings.showUsageNetworkErrors ?? false);
        setShowCustomCloudServer(settings.showCustomCloudServer ?? false);
        setSharedGroups(sharedGroupNames(settings.providerGroups ?? [], settings.accountGroups ?? []));
      })
      .catch((error) => notify(String(error)));
  }, [notify]);
  const saveProviderGroups = useCallback(async (groups: string[]) => {
    try {
      setSharedGroups(await updateProviderGroups(groups));
    } catch (error) {
      notify(String(error));
      throw error;
    }
  }, [notify]);
  const saveAccountGroups = saveProviderGroups;
  const changeGroupMembers = useCallback(async (group: string, nextGroup: string) => {
    const changed = await changeSharedGroupMembers({
      group, nextGroup, accounts: manager.accounts, providers: providerManager.providers,
      changeAccounts: manager.changeAccountGroups, changeProviders: providerManager.changeProviderGroups,
    });
    if (changed && providerManager.localProxy?.concurrentAccountGroup === group) {
      await providerManager.setProxyConcurrentRouting(
        providerManager.localProxy.concurrentAccountRoutingEnabled, nextGroup || null,
      );
    }
    return changed;
  }, [manager.accounts, manager.changeAccountGroups, providerManager.providers, providerManager.changeProviderGroups,
    providerManager.localProxy, providerManager.setProxyConcurrentRouting]);
  const changeAccountGroup = useCallback(async (id: string, group: string) => {
    const changed = await manager.changeAccountGroup(id, group);
    const normalizedGroup = group.trim();
    if (changed && normalizedGroup) {
      setSharedGroups((current) => current.includes(normalizedGroup)
        ? current
        : [...current, normalizedGroup]);
    }
    return changed;
  }, [manager.changeAccountGroup]);
  const managedAccountGroups = useMemo(() => [...new Set([
    ...sharedGroups,
    ...manager.accounts.map((account) => account.group),
    ...providerManager.providers.filter(provider => provider.kind === "custom").map(provider => provider.group),
  ].filter(Boolean))], [sharedGroups, manager.accounts, providerManager.providers]);
  const resetCredits = useResetCredits(manager.accounts, notify, t);
  const activeAccount = manager.accounts.find(account => account.active && account.accountSource !== 'claudeCode') ?? null;
  const activeProvider = providerManager.activeProvider;
  const thirdPartySubagentModels = useMemo(() => {
    if (!activeProvider || activeProvider.kind !== "custom") return ["sol", "terra", "luna"];
    return [...new Set([activeProvider.model, ...activeProvider.models].map((model) => model.trim())
      .filter(Boolean))];
  }, [activeProvider]);
  const thirdPartySubagentModel = activeProvider?.kind === "custom"
    && !thirdPartySubagentModels.includes(thirdPartyAppIntegration.settings.claudeSubagentModel)
    ? (thirdPartySubagentModels[0] ?? thirdPartyAppIntegration.settings.claudeSubagentModel)
    : thirdPartyAppIntegration.settings.claudeSubagentModel;
  const concurrentRoutingActive = Boolean(
    providerManager.localProxy?.running
      && providerManager.localProxy.concurrentAccountRoutingEnabled,
  );
  const concurrentAutoRefreshAccountIds = useMemo(
    () => manager.accounts
      .filter((account) => account.autoSwitchEnabled
        && (!providerManager.localProxy?.concurrentAccountGroup
          || account.group === providerManager.localProxy.concurrentAccountGroup))
      .map((account) => account.id),
    [manager.accounts, providerManager.localProxy?.concurrentAccountGroup],
  );
  const configuredBalanceProviders = useMemo(
    () => providerManager.providers.filter((provider) => Boolean(provider.balancePlatform)),
    [providerManager.providers],
  );
  const refreshConfiguredProviderBalances = useCallback(async () => {
    if (!configuredBalanceProviders.length) return;
    providerBalanceRefreshCountRef.current += 1;
    setRefreshingProviderBalances(true);
    try {
      await refreshProviderBalances(configuredBalanceProviders);
    } finally {
      providerBalanceRefreshCountRef.current -= 1;
      if (providerBalanceRefreshCountRef.current === 0) {
        setRefreshingProviderBalances(false);
      }
    }
  }, [configuredBalanceProviders]);
  const currentAutoRefreshTarget = concurrentRoutingActive
    ? concurrentAutoRefreshAccountIds.length
      ? t("settings.accountAutoRefresh.concurrent", { count: concurrentAutoRefreshAccountIds.length })
      : null
    : activeProvider?.balancePlatform
      ? activeProvider.name
      : activeAccount?.email ?? null;
  const refreshTokenCostCurrency = useCallback(async () => {
    if (!loadTokenCostDisplaySettings().currencyCode) return;
    try {
      const rates = await fetchCloudCurrencyRates();
      refreshTokenCostCurrencyRate(rates.currencies);
    } catch {
      // A currency refresh must not interrupt the global usage refresh.
    }
  }, []);
  const autoRefresh = useAutoRefresh();
  const accountAutoRefresh = useAccountAutoRefresh();
  useUsageSubscription(manager.accounts.map(account => account.id),
    configuredBalanceProviders.map(provider => provider.id), autoRefresh.enabled ? autoRefresh.seconds : null);
  useUsageSubscription(concurrentRoutingActive ? concurrentAutoRefreshAccountIds : activeAccount ? [activeAccount.id] : [],
    !concurrentRoutingActive && activeProvider?.balancePlatform ? [activeProvider.id] : [],
    accountAutoRefresh.enabled ? accountAutoRefresh.seconds : null);
  const openLogin = useCallback((source: OfficialAccountSource = "codex") => {
    setLoginSource(source);
    setShowLogin(true);
  }, []);
  const openCloudLogin = useCallback(() => {
    setCloudSessionExpired(false);
    setShowCloudLogin(true);
  }, []);
  const openCloudAccount = useCallback(() => setShowCloudAccount(true), []);
  const [toolHost, setToolHost] = useState<RemoteToolHost>();
  const localAgents = useLocalAgentSetting();
  const computers = useGuiComputers({
    localAgents,
    active: ["accounts", "codexGui", "portMappings", "ports", "tablet-display", "android-display", "remoteDesktop",
      "ssh", "browser", "webhooks"].includes(page),
    login: openCloudLogin,
    identity: cloud.state.authenticated && cloud.state.baseUrl && cloud.state.userId
      ? { baseUrl: cloud.state.baseUrl, userId: cloud.state.userId } : null });
  const { baseUrl: tabletServer, userId: tabletOwner } = computers.identity ?? {};
  useEffect(() => {
    tabletHost.setAccount(tabletServer && tabletOwner ? { baseUrl: tabletServer, userId: tabletOwner } : null);
    return () => tabletHost.setAccount(null);
  }, [tabletServer, tabletOwner]);
  const androidHost = useAndroidHost({
    owner: JSON.stringify([computers.identity?.baseUrl, computers.identity?.userId]),
    devices: computers.devices, active: page === "android-display", allowLocal: true,
  });
  const toolDeviceId = page === "ports" ? computers.current?.deviceId : androidHost.requestedId;
  const sshHosts = useSshHosts(JSON.stringify(computers.identity));
  const webhooks = useDesktopWebhookClient(computers.identity);
  const webhookPending = useWebhookPending(webhooks?.pending);
  const refreshUsage = useCallback((id: string) => {
    void manager.refreshUsage(id);
  }, [manager.refreshUsage]);
  const deleteAccount = useCallback((id: string) => {
    void manager.deleteAccount(id);
  }, [manager.deleteAccount]);
  const setAccountAutoSwitchEnabled = useCallback((id: string, enabled: boolean) => {
    void manager.setAutoSwitchEnabled(id, enabled);
  }, [manager.setAutoSwitchEnabled]);
  const saveAccountNote = useCallback((id: string, details: AccountDetailsDraft) => (
    manager.saveAccountNote(id, details)
  ), [manager.saveAccountNote]);
  const switchProviderModel = useCallback((id: string, model: string) => {
    void providerManager.switchModel(id, model);
  }, [providerManager.switchModel]);
  const setProviderModelControl = useCallback((id: string, controlledByCodex: boolean) => {
    void providerManager.setModelControl(id, controlledByCodex);
  }, [providerManager.setModelControl]);
  const deleteProvider = useCallback((id: string) => {
    void providerManager.deleteProvider(id);
  }, [providerManager.deleteProvider]);
  const loadResetCredits = useCallback((id: string, force?: boolean) => {
    void resetCredits.refreshAccount(id, force);
  }, [resetCredits.refreshAccount]);
  const useResetCredit = useCallback(async (id: string) => {
    setResetCreditBusyAccountId(id);
    try {
      await consumeResetCredit(id);
      notify(t("toast.resetCreditConsumed"));
      await Promise.allSettled([
        resetCredits.refreshAccount(id, true),
        manager.refreshUsage(id, true, false),
      ]);
    } catch (error) {
      notify(String(error));
    } finally {
      setResetCreditBusyAccountId(null);
    }
  }, [manager.refreshUsage, notify, resetCredits.refreshAccount, t]);
  const changeWebProxyPort = useCallback(async (port: number | null) => {
    setWebProxyPortLoading(true);
    try {
      const settings = await updateWebProxyPort(port);
      setWebProxyPort(settings.webProxyPort ?? null);
      setWebProxyListenOnAllInterfaces(settings.webProxyListenOnAllInterfaces ?? false);
      if (!hasLocalBackend) await providerManager.reload();
      notify(t(port === null ? "toast.webServerDisabled" : "toast.webServerStarted", {
        port: port ?? "",
      }));
    } catch (error) {
      notify(String(error));
    } finally {
      setWebProxyPortLoading(false);
    }
  }, [notify, providerManager.reload, t]);

  const changeWebProxyListenOnAllInterfaces = useCallback(async (enabled: boolean) => {
    setWebProxyPortLoading(true);
    try {
      const settings = await updateWebProxyListenOnAllInterfaces(enabled);
      setWebProxyPort(settings.webProxyPort ?? null);
      setWebProxyListenOnAllInterfaces(settings.webProxyListenOnAllInterfaces ?? false);
      notify(t(enabled ? "toast.webServerLanEnabled" : "toast.webServerLanDisabled"));
    } catch (error) {
      notify(String(error));
    } finally {
      setWebProxyPortLoading(false);
    }
  }, [notify, t]);

  const copyWebProxyKey = useCallback(async () => {
    try {
      await copyWebProxyLanApiKey();
      notify(t("providers.proxy.lanApiKeyCopied"));
    } catch (error) {
      notify(String(error));
    }
  }, [notify, t]);

  const saveNetworkProxy = useCallback(async (settings: NetworkProxySettings) => {
    setNetworkProxyLoading(true);
    try {
      const saved = await updateNetworkProxy(settings);
      setNetworkProxy(saved.networkProxy ?? DEFAULT_NETWORK_PROXY);
      notify(t(settings.enabled ? "toast.networkProxyEnabled" : "toast.networkProxyDisabled"));
      return true;
    } catch (error) {
      notify(String(error));
      return false;
    } finally {
      setNetworkProxyLoading(false);
    }
  }, [notify, t]);

  const changeAutoDisableStatusCodes = useCallback(async (statusCodes: number[]) => {
    setAutoDisableStatusCodes(statusCodes);
    setAutoDisableStatusCodesLoading(true);
    try {
      const settings = await updateAutoDisableStatusCodes(statusCodes);
      setAutoDisableStatusCodes(
        settings.autoDisableStatusCodes ?? [...DEFAULT_AUTO_DISABLE_STATUS_CODES],
      );
    } catch (error) {
      notify(String(error));
      try {
        const settings = await loadAppSettings();
        setAutoDisableStatusCodes(
          settings.autoDisableStatusCodes ?? [...DEFAULT_AUTO_DISABLE_STATUS_CODES],
        );
      } catch {
        // Keep the last known saved value when settings cannot be reloaded.
      }
    } finally {
      setAutoDisableStatusCodesLoading(false);
    }
  }, [notify]);
  const changeShowUsageNetworkErrors = useCallback(async (enabled: boolean) => {
    setShowUsageNetworkErrors(enabled);
    setShowUsageNetworkErrorsLoading(true);
    try {
      const settings = await updateShowUsageNetworkErrors(enabled);
      setShowUsageNetworkErrors(settings.showUsageNetworkErrors ?? false);
    } catch (error) {
      notify(String(error));
      try {
        const settings = await loadAppSettings();
        setShowUsageNetworkErrors(settings.showUsageNetworkErrors ?? false);
      } catch {
        // Keep the last known saved value when settings cannot be reloaded.
      }
    } finally {
      setShowUsageNetworkErrorsLoading(false);
    }
  }, [notify]);
  const openWebVersion = useCallback((url: string) => {
    void openUrl(url).catch((error) => notify(String(error)));
  }, [notify]);
  const changeThemeColor = useCallback((color: string) => {
    void themeColor.setColor(color);
  }, [themeColor.setColor]);
  const saveCloudBaseUrl = useCallback(async (baseUrl: string) => {
    const previousBaseUrl = cloud.state.baseUrl?.trim().replace(/\/+$/, "") ?? "";
    const requestedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    if (previousBaseUrl && !requestedBaseUrl) {
      await reportBaseUrlChange().catch(() => undefined);
    }
    const nextState = await cloud.saveBaseUrl(baseUrl);
    const nextBaseUrl = nextState.baseUrl?.trim().replace(/\/+$/, "") ?? "";
    if (nextBaseUrl && nextBaseUrl !== previousBaseUrl) {
      void reportBaseUrlChange().catch(() => undefined);
    }
  }, [cloud.saveBaseUrl, cloud.state.baseUrl]);
  const loginCloudAccount = useCallback(async (
    email: string,
    password: string,
    rememberPassword: boolean,
  ) => {
    const ok = await cloud.login(email, password, rememberPassword);
    if (ok) {
      cloudSessionPromptedRef.current = false;
      await Promise.all([manager.reload(), providerManager.reload()]);
    }
    return ok;
  }, [cloud.login, manager.reload, providerManager.reload]);
  const registerCloudAccount = useCallback(async (
    email: string,
    password: string,
    verificationCode: string,
    rememberPassword: boolean,
  ) => {
    const ok = await cloud.register(email, password, verificationCode, rememberPassword);
    if (ok) {
      cloudSessionPromptedRef.current = false;
      await Promise.all([manager.reload(), providerManager.reload()]);
    }
    return ok;
  }, [cloud.register, manager.reload, providerManager.reload]);
  const openCloudPasswordReset = useCallback(() => {
    const baseUrl = (cloud.state.baseUrl?.trim() || DEFAULT_CLOUD_BASE_URL).replace(/\/+$/, "");
    const resetUrl = `${baseUrl}/admin/reset-password`;
    void openUrl(resetUrl).catch((error) => notify(String(error)));
  }, [cloud.state.baseUrl, notify]);
  const syncCloud = useCallback(async () => {
    const result = await cloud.sync();
    if (result) {
      await totpManager.syncCloud();
      await manager.reload();
      await providerManager.reload();
    }
  }, [cloud.sync, manager.reload, providerManager.reload, totpManager.syncCloud]);
  const changeFloatingBubble = useCallback((enabled: boolean) => {
    void floatingBubble.setEnabled(enabled);
  }, [floatingBubble.setEnabled]);
  const changeLaunchAtStartup = useCallback((enabled: boolean) => {
    void launchAtStartup.setEnabled(enabled);
  }, [launchAtStartup.setEnabled]);
  const changeCloseToTray = useCallback((enabled: boolean) => {
    void closeToTray.setEnabled(enabled);
  }, [closeToTray.setEnabled]);
  const changeBubbleResetDisplay = useCallback((display: BubbleResetDisplay) => {
    void bubbleResetDisplay.setDisplay(display);
  }, [bubbleResetDisplay.setDisplay]);
  const changeBubbleStyle = useCallback((style: BubbleStyle) => {
    void bubbleStyle.setStyle(style);
  }, [bubbleStyle.setStyle]);
  const changePrivacyMode = useCallback((enabled: boolean) => {
    void privacyMode.setEnabled(enabled);
  }, [privacyMode.setEnabled]);
  const changeHideAccountNotes = useCallback((enabled: boolean) => {
    void privacyMode.setHideAccountNotes(enabled);
  }, [privacyMode.setHideAccountNotes]);
  const openFolder = useCallback((target: Parameters<typeof openManagedFolder>[0]) => {
    if (!hasLocalBackend) {
      notify(t("toast.previewOpenFolder"));
      return;
    }
    void openManagedFolder(target).catch((error) => notify(String(error)));
  }, [notify, t]);
  const openCodexHome = useCallback(() => {
    openFolder("codexHome");
  }, [openFolder]);
  const exportLogs = useCallback(async () => {
    notify(isDesktopApp ? t("toast.exportLogsPrompt") : hasLocalBackend
      ? uiText("client.downloads.preparingDownload") : t("toast.previewNoFile"));
    setExportingLogs(true);
    try {
      const result = await chooseAndExportDiagnosticLogs();
      if (result.status === "exported") {
        notify(isDesktopApp ? t("toast.logsExported") : uiText("client.desktopMisc.browserDownloadStarted"));
      }
    } catch (error) {
      notify(String(error));
    } finally {
      setExportingLogs(false);
    }
  }, [notify, t]);
  const openHelp = useCallback(() => setShowHelp(true), []);

  const sendFeedback = useCallback(async (content: string, contactEmail: string | null, images: File[]) => {
    await submitFeedback(content, manager.info?.version ?? "0.1.0", contactEmail, images);
    notify(t("feedback.success"));
  }, [manager.info?.version, notify, t]);

  useCloudContentLifecycle(cloudContent, cloud.state.baseUrl);

  useEffect(() => {
    void reportFirstInstallation().then(() => reportDeviceActivity()).catch(() => undefined);
  }, [cloud.state.baseUrl]);

  const startLogin = (embedded: boolean, privateMode = false) => {
    setShowLogin(false);
    void manager.startLogin(embedded, privateMode);
  };
  const startWebSessionLogin = () => {
    setShowLogin(false);
    void manager.startWebSessionLogin();
  };
  const importAccountJson = () => {
    setShowLogin(false);
    void manager.importAccountJson();
  };
  const importAccountJsonFromClipboard = () => {
    setShowLogin(false);
    void manager.importAccountJsonFromClipboard();
  };
  const refreshAll = () => {
    void manager.refreshAll();
    void antigravity.refreshAll();
    void refreshConfiguredProviderBalances();
    void refreshTokenCostCurrency();
    void loadAnnouncement();
    void loadNotifications();
    void loadFaqs();
  };
  const restartChatGptProcess = useCallback(async () => {
    setChatGptOperation("restart");
    try {
      await restartChatGpt();
      notify(hasLocalBackend ? t("toast.chatGptRestarted") : t("toast.previewRestartChatGpt"));
    } catch (error) {
      notify(String(error));
    } finally {
      setChatGptOperation(null);
    }
  }, [notify, t]);
  const launchChatGptProcess = useCallback(async () => {
    setChatGptOperation("start");
    try {
      const started = await launchChatGpt();
      notify(hasLocalBackend
        ? t(started ? "toast.chatGptStarted" : "toast.chatGptAlreadyRunning")
        : t("toast.previewStartChatGpt"));
    } catch (error) {
      notify(String(error));
    } finally {
      setChatGptOperation(null);
    }
  }, [notify, t]);
  const confirmRestartChatGpt = useCallback(() => {
    Modal.confirm({
      title: t("actions.restartChatGptConfirmTitle"),
      content: <span className="compact-confirm-copy">{t("actions.restartChatGptConfirmDescription")}</span>,
      okText: t("actions.restartChatGpt"),
      cancelText: t("table.cancel"),
      okButtonProps: { danger: true },
      onOk: restartChatGptProcess,
    });
  }, [restartChatGptProcess, t]);
  const switchAccount = useCallback(async (id: string) => {
    const localProxyRunning = Boolean(providerManager.localProxy?.running);
    await manager.switchAccount(id, localProxyRunning);
  }, [
    manager.switchAccount,
    providerManager.localProxy?.running,
  ]);
  const switchProvider = useCallback(async (id: string) => {
    await providerManager.switchProvider(id);
  }, [providerManager.switchProvider]);
  const switchProviderGroup = useCallback(async (group: string) => {
    await providerManager.switchProviderGroup(group);
  }, [providerManager.switchProviderGroup]);
  const openTokenUsage = useCallback(async () => {
    try {
      await showTokenUsageWindow();
    } catch (error) {
      notify(String(error));
    }
  }, [notify]);
  const openExternalUrl = useCallback((url: string) => {
    void openUrl(url).catch((error) => notify(String(error)));
  }, [notify]);
  const openRepository = useCallback(() => {
    openExternalUrl(REPOSITORY_URL);
  }, [openExternalUrl]);
  const downloadAndroidApk = useCallback(async () => {
    const releasePageUrl = `${REPOSITORY_URL}/releases/latest`;
    if (isHostedWebApp) {
      openExternalUrl(releasePageUrl);
      return;
    }
    try {
      const response = await fetch(LATEST_RELEASE_API_URL, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!response.ok) throw new Error(response.statusText);
      const release = await response.json() as {
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const apkUrl = findAndroidReleaseAsset(release.assets)?.browser_download_url;
      openExternalUrl(apkUrl ?? releasePageUrl);
    } catch {
      openExternalUrl(releasePageUrl);
    }
  }, [openExternalUrl]);
  const openCloudWebVersion = useCallback(() => {
    const baseUrl = (cloud.state.baseUrl?.trim() || DEFAULT_CLOUD_BASE_URL).replace(/\/+$/, "");
    openExternalUrl(`${baseUrl}/web`);
  }, [cloud.state.baseUrl, openExternalUrl]);
  const appUpdate = useAppUpdate(notify, t);
  const {
    availableUpdate, checkAboutVersion, checkForUpdates, downloadingUpdate,
    downloadRequested: installAfterDownloadRequested, downloadUpdate, helpVersionState,
    installingUpdate, installUpdate, setShowUpdatePrompt, showAvailableUpdate, showUpdatePrompt,
    updateDownloaded, updateInstallError, updateDownloadProgress,
  } = appUpdate;
  const openAbout = useCallback(() => {
    setShowAbout(true);
    checkAboutVersion();
  }, [checkAboutVersion]);
  const openHelpUpdate = useCallback(() => {
    if (!showAvailableUpdate()) return;
    setShowAbout(false);
    setShowHelp(false);
  }, [showAvailableUpdate]);
  const handleSystemMenuAction = (action: SystemMenuAction) => {
    switch (action) {
      case "add-account":
        openLogin();
        break;
      case "import-archive":
        void manager.importAccountArchive();
        break;
      case "export-archive":
        void manager.exportAccountArchive();
        break;
      case "open-codex-home":
        openCodexHome();
        break;
      case "open-remote-ai-home":
        openFolder("remoteAiHome");
        break;
      case "restart-app":
        void restartApplication();
        break;
      case "quit-app":
        void quitApplication();
        break;
      case "navigation-style-top":
      case "navigation-style-sidebar":
        navigationStyle.setStyle(action === "navigation-style-top" ? "top" : "sidebar");
        break;
      case "accounts":
        setPage("accounts");
        break;
      case "providers":
        setPage("providers");
        break;
      case "codex-gui":
        setPage("codexGui");
        break;
      case "claude-code":
        setPage("claudeCode");
        break;
      case "token-usage":
        setPage("tokens");
        break;
      case "dream-skin":
        setPage("dreamSkin");
        break;
      case "skills":
        setPage("skills");
        break;
      case "codex-config":
        setPage("codexConfig");
        break;
      case "coze":
        setPage("coze");
        break;
      case "discovery":
        setPage("discovery");
        break;
      case "sessions":
        setPage("sessions");
        break;
      case "proxy-sessions":
        openProxySessions();
        break;
      case "totp":
        setPage("totp");
        break;
      case "log-diagnostics":
        setPage("logDiagnostics");
        break;
      case "downloads":
        setPage("downloads");
        break;
      case "lounge":
        setPage("lounge");
        break;
      case "browser":
        setPage("browser");
        break;
      case "system-prompts":
        setPage("systemPrompts");
        break;
      case "settings":
        setPage("settings");
        break;
      case "refresh-all":
        refreshAll();
        break;
      case "refresh-reset-credits":
        void resetCredits.refreshAll();
        break;
      case "open-token-window":
        void openTokenUsage();
        break;
      case "network-proxy":
        setShowNetworkProxy(true);
        break;
      case "start-chatgpt":
        void launchChatGptProcess();
        break;
      case "restart-chatgpt":
        confirmRestartChatGpt();
        break;
      case "export-logs":
        void exportLogs();
        break;
      case "cloud-account":
        if (cloud.state.authenticated) openCloudAccount();
        else openCloudLogin();
        break;
      case "cloud-sync":
        if (cloud.state.authenticated) void syncCloud();
        else openCloudLogin();
        break;
      case "cloud-logout":
        if (cloud.state.authenticated) void cloud.logout();
        break;
      case "notifications": {
        markNotificationsSeen();
        setNotificationsOpen(true);
        break;
      }
      case "help":
        openHelp();
        break;
      case "check-update":
        void checkForUpdates();
        break;
      case "feedback":
        setShowFeedback(true);
        break;
      case "repository":
        openRepository();
        break;
      case "about":
        openAbout();
        break;
    }
  };

  const localizedAnnouncementContent = announcement
    ? (language === "zh" ? announcement.contentZh : announcement.contentEn)?.trim()
      || announcement.content?.trim()
    : "";
  const announcementText = localizedAnnouncementContent || t("announcement.welcome");
  const announcementLink = normalizeHttpUrl(announcement?.link);
  const announcementStyle = announcementColors(announcement, themeMode.mode);
  const openAnnouncementLink = () => {
    if (!announcementLink) return;
    if (hasLocalBackend) {
      void reportAnnouncementClick(announcementLink, announcement?.updatedAt).catch(() => undefined);
    }
    void openUrl(announcementLink).catch((error) => notify(String(error)));
  };
  const openExternalLink = (link: string) => {
    const normalized = normalizeHttpUrl(link);
    if (!normalized) return;
    void openUrl(normalized).catch((error) => notify(String(error)));
  };
  const chatGptActionMenu = (
    <ChatGptMenu owner={LOCAL_DOWNLOAD_OWNER} notify={notify}
      buildArch={isDesktopApp ? import.meta.env.TAURI_ENV_ARCH : undefined}
      actions={[
        {
          key: "start",
          icon: <Play className={chatGptOperation === "start" ? "spin" : undefined} size={15} />,
          label: t("actions.startChatGpt"),
          onClick: () => void launchChatGptProcess(),
          disabled: chatGptOperation !== null,
        },
        {
          key: "restart",
          icon: <RotateCcw className={chatGptOperation === "restart" ? "spin" : undefined} size={15} />,
          label: t("actions.restartChatGpt"),
          onClick: confirmRestartChatGpt,
          disabled: chatGptOperation !== null,
        },
      ]}>
      <button type="button" className="refresh-all chatgpt-menu-button" aria-haspopup="menu" disabled={chatGptOperation !== null}>
        <Play size={17} />{t("actions.chatGpt")}
      </button>
    </ChatGptMenu>
  );
  const refreshActionMenu = (
    <div className="refresh-all-wrap">
      <Dropdown
        trigger={["hover"]}
        menu={{
          items: [
            {
              key: "usage",
              icon: <RefreshCw
                className={manager.refreshingAll || antigravity.busy || refreshingProviderBalances ? "spin" : undefined}
                size={15} />,
              label: t("actions.refreshAll"),
              disabled: manager.refreshingAll || antigravity.busy
                || refreshingProviderBalances
                || (!manager.accounts.length && !configuredBalanceProviders.length && !antigravity.accounts.length),
            },
            {
              key: "resetCredits",
              icon: <CalendarClock className={resetCredits.refreshingAll ? "spin" : undefined} size={15} />,
              label: t("actions.refreshResetCredits"),
              disabled: resetCredits.refreshingAll || !manager.accounts.length,
            },
          ],
          onClick: ({ key }) => {
            if (key === "usage") refreshAll();
            if (key === "resetCredits") void resetCredits.refreshAll();
          },
        }}
      >
        <button type="button" className="refresh-all"
          disabled={!manager.accounts.length && !configuredBalanceProviders.length && !antigravity.accounts.length}>
          <RefreshCw
            className={manager.refreshingAll || antigravity.busy
              || refreshingProviderBalances || resetCredits.refreshingAll
              ? "spin" : undefined}
            size={17} />
          {t("actions.refresh")}
        </button>
      </Dropdown>
    </div>
  );
  const menuItems = buildDashboardMenuItems(t, cloud.state.authenticated, isDesktopApp);
  const proxyRunning = Boolean(providerManager.localProxy?.running);
  const proxyStartDisabledReason = !hasLocalBackend && !providerManager.localProxy?.port
    ? t("providers.proxy.webPortRequired")
    : activeAccount && !activeAccount.localProxyCompatible
      ? t("providers.proxy.agentIdentityUnsupported")
      : undefined;
  const proxyControlsBusy = providerManager.proxyBusy || chatGptOperation !== null;
  const sidebarNavigationEnabled = navigationStyle.style === "sidebar";
  useSyncDownloadAccount(downloadOwner);
  useDesktopMailDownloads(cloud.state);
  const proxySpeedControl = <ExternalProxySpeedButton proxy={providerManager.localProxy}
    busy={providerManager.proxyBusy} onChange={providerManager.setProxyServiceTier} t={t} />;
  const proxyTopbarActions = (
    <ProxyTopbarActions manager={providerManager} showSessionManager={!sidebarNavigationEnabled}
      onOpenSessions={openProxySessions} t={t} />
  );
  const accountToolbox = (
    <AccountToolbox t={t}
      onSystemPrompts={isAccountManagementPage(page) ? () => setPage("systemPrompts") : undefined}
      navigation={sidebarNavigationEnabled ? undefined : {
        page, onPageChange: setPage, downloadOwner,
        mailUnread, webhookPending, loungeUnread: lounge.state.unread, loungeAvailable: cloud.state.authenticated }}>
      {sidebarNavigationEnabled && <>
        <button type="button" className="refresh-all" onClick={() => setPage("dreamSkin")}>
          <Palette size={15} /><span>{t("nav.dreamSkin")}</span>
        </button>
        <button type="button" className="refresh-all" onClick={() => setPage("skills")}>
          <PackageOpen size={15} /><span>{t("nav.skills")}</span>
        </button>
      </>}
      {(page === "accounts" || page === "providers") && <>
        {proxyRunning && <CloudRecycleBin t={t} disabled={!cloud.state.authenticated}
          triggerClassName="refresh-all" />}
        <button type="button" className="refresh-all" onClick={() => setPage("codexConfig")}>
          <FileSliders size={14} /><span>{t("nav.codexConfig")}</span>
        </button>
        <CodexConfigRepairButton disabled={providerManager.proxyBusy} notify={notify} t={t} />
        <AccountDisplayTabs displayMode={accountDisplayMode.displayMode}
          onChange={accountDisplayMode.setDisplayMode} t={t} />
      </>}
    </AccountToolbox>
  );
  const officialAccountActions = (
    <>
      {managedAccountGroups.length > 0 && <AccountGroupManager accounts={manager.accounts}
        additionalMembers={providerManager.providers.filter(provider => provider.kind === "custom")}
        onChangeGroupMembers={changeGroupMembers}
        concurrentGroup={providerManager.localProxy?.concurrentAccountGroup ?? null}
        concurrentRoutingEnabled={providerManager.localProxy?.concurrentAccountRoutingEnabled ?? false}
        groups={managedAccountGroups} onChangeMany={manager.changeAccountGroups}
        onConcurrentRoutingChange={providerManager.setProxyConcurrentRouting}
        onGroupsChange={saveAccountGroups} t={t} />}
      <AccountImageModelButton accounts={manager.accounts} disabled={!proxyRunning}
        providers={providerManager.providers}
        inputTarget={providerManager.localProxy?.imageInputTarget}
        outputTarget={providerManager.localProxy?.imageOutputTarget}
        busy={providerManager.proxyBusy} onChange={providerManager.setProxyImageModel}
        privacyMode={privacyMode.enabled} t={t} />
      {!sidebarNavigationEnabled && <Button className="refresh-all proxy-topbar-action" size="small"
        icon={<ShieldCheck size={14} />} onClick={() => setPage("totp")}>{t("totp.action")}</Button>}
    </>
  );
  const menuTools = (
    <DashboardMenuTools webhookPending={webhookPending} actions={{
      checkForUpdates: () => void checkForUpdates(),
      downloadAndroidApk: () => void downloadAndroidApk(),
      openAbout,
      openCloudAccount,
      openCloudLogin,
      openCloudWebVersion,
      openFeedback: () => setShowFeedback(true),
      openHelp,
      openNotificationLink: openExternalLink,
      openWebhookInbox: () => {
        if (page === "webhooks") window.dispatchEvent(new Event(OPEN_INBOX));
        else setPage("webhooks");
      },
      openRepository,
      openSettings: () => setPage("settings"),
      syncCloud: () => void syncCloud(),
    }} appUpdate={appUpdate} cloud={cloud} cloudContent={cloudContent} language={language} loungeUser={lounge.state.user}
      onToggleThemeMode={themeMode.toggleMode} t={t} themeMode={themeMode.mode} />
  );
  const sidebarToggleLabel = t(navigationStyle.sidebarCollapsed
    ? "nav.expandSidebar"
    : "nav.collapseSidebar");
  const SidebarToggleIcon = navigationStyle.sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;
  const sidebarToggle = sidebarNavigationEnabled && (
    <button type="button" className="sidebar-collapse-button" aria-label={sidebarToggleLabel}
      title={sidebarToggleLabel} aria-expanded={!navigationStyle.sidebarCollapsed}
      onClick={() => navigationStyle.setSidebarCollapsed(!navigationStyle.sidebarCollapsed)}>
      <SidebarToggleIcon size="1em" aria-hidden="true" />
    </button>
  );

  return (
    <ExtensionMarketContext.Provider value={cloud.state.baseUrl?.trim() || DEFAULT_CLOUD_BASE_URL}>
    <RecentWorkbooksContext.Provider value={workbooks.recents}>
    <BookmarkProvider scope={cloud.state.authenticated
      ? JSON.stringify([cloud.state.baseUrl, cloud.state.userId]) : 'guest'}
      channel={cloud.state.authenticated ? lounge.controller.bookmarks : undefined}
      keyStorage={desktopBrowserVaultKeyStorage}>
    <ConfigProvider locale={{ zh: zhCN, en: enUS, ru: ruRU, ja: jaJP }[language]} theme={{
      algorithm: themeMode.appliedMode === "dark"
        ? [antdTheme.darkAlgorithm, antdTheme.compactAlgorithm]
        : antdTheme.compactAlgorithm,
      token: {
        colorPrimary: themeColor.appliedColor,
        borderRadius: 6,
        fontFamily: "\"DM Sans\", \"Microsoft YaHei UI\", sans-serif",
      },
    }}>
      <HostedNotificationCenter />
      {webhooks && <WebhookAlerts key={JSON.stringify(computers.identity)} active={page === 'webhooks'}
        openInbox={() => setPage('webhooks')} />}
      <DiscoveryReferenceProvider owner={downloadOwner || LOCAL_DOWNLOAD_OWNER} page={page}
        openChat={() => setPage('codexGui')} report={notify}>
      <BrowserNavigationProvider downloadOwner={downloadOwner || LOCAL_DOWNLOAD_OWNER} onOpen={() => {
        if (page === 'lounge' || isDocumentModule(page)) setBrowserReturnPage(page);
        setPage('browser');
      }}>
      <DesktopOpenProvider page={page} select={setPage} ready={!cloud.loading} t={t}>
      <MappingSessions identity={computers.identity} devices={computers.mappingDevices} localDevice={computers.localDevice}>
      {browserDownloadMessages}
      <BrowserPdfPreviews />
      <DesktopAgent computers={computers} />
      <div className={`app-shell${NATIVE_WINDOW_CONTROLS_ENABLED ? " custom-titlebar-shell" : ""}${
        sidebarNavigationEnabled ? " sidebar-navigation-shell" : ""
      }${sidebarNavigationEnabled && navigationStyle.sidebarCollapsed ? " sidebar-collapsed" : ""}${
        page === "browser" ? " browser-window-shell" : ""
      }`}>
        {(page !== "browser" || !NATIVE_WINDOW_CONTROLS_ENABLED) && <DashboardTopbar menuItems={menuItems} pins={discoveryPins}
          nativeWindowControls={NATIVE_WINDOW_CONTROLS_ENABLED}
          navigationStyle={navigationStyle.style}
          onMenuAction={(action) => handleSystemMenuAction(action as SystemMenuAction)}
          onSearch={() => setShowMenuSearch(true)} onWindowError={notify} t={t}
          sidebarToggle={sidebarToggle}
          tools={<><KeyringSetup />{menuTools}</>} />}
        {page === "browser" && <div className="pm-browser browser-tabstrip-host" ref={setBrowserTabBarHost} />}
        {sidebarNavigationEnabled && (
          <aside className="app-sidebar" data-tauri-drag-region>
            <button type="button" className="brand sidebar-brand" onClick={openRepository}
              aria-label={t("help.github")} title={t("help.github")}>
              <img className="brand-logo" src={APP_LOGO_URL} alt="" />
              <span className="brand-name">Remote AI</span>
            </button>
            <DashboardNavigation collapsed={navigationStyle.sidebarCollapsed} pinned={discoveryPins.pinned}
              downloadOwner={downloadOwner}
              loungeUnread={lounge.state.unread}
              mailUnread={mailUnread} webhookPending={webhookPending}
              loungeAvailable={cloud.state.authenticated}
              onPageChange={setPage} page={page} t={t} variant="sidebar" />
          </aside>
        )}
        <header className="app-menu" hidden={sidebarNavigationEnabled &&
          ["codexGui", "coze", "lounge", "browser", "remoteDesktop", "portMappings", "ports", "tablet-display", "android-display", "webhooks",
            "ssh", "discovery", "mind-map", "notes", "boards", "workbooks", "presentations"].includes(page)}>
          {!sidebarNavigationEnabled && (
            <button type="button" className="brand" onClick={openRepository}
              aria-label={t("help.github")} title={t("help.github")}>
              <img className="brand-logo" src={APP_LOGO_URL} alt="" />
              <span className="brand-name">Remote AI</span>
            </button>
          )}
          {!["codexGui", "coze", "browser", "remoteDesktop", "portMappings", "ports", "tablet-display", "android-display", "webhooks",
            "ssh", "discovery", "mind-map", "notes", "boards", "workbooks", "presentations"].includes(page)
            && <AnnouncementBanner link={announcementLink}
            onOpenLink={openAnnouncementLink}
            scrollDurationSeconds={announcement?.scrollDurationSeconds ?? 22}
            style={announcementStyle} text={announcementText}
            trackKey={`${language}:${announcementText}`} />}
          {!sidebarNavigationEnabled && (
            <DashboardNavigation onPageChange={setPage} page={page} t={t} />
          )}
          {!sidebarNavigationEnabled && !isAccountManagementPage(page) && accountToolbox}
        </header>

        <main className={page === "accounts" ? "accounts-main"
          : page === "browser" || page === "ssh" || page === "remoteDesktop" || page === "ports"
            || page === "android-display" || page === "tablet-display" || page === "webhooks"
            ? "browser-desktop-main"
          : page === "lounge" || page === "mailbox" || page === "mind-map" || page === "notes"
            || page === "boards" || page === "workbooks" || page === "presentations"
            ? "lounge-desktop-main"
          : page === "codexGui" ? codexGuiStyles.main
          : page === "coze" ? cozeStyles.main
          : page === "providers" ? "providers-main"
          : page === "logDiagnostics" ? logDiagnosticsStyles.main
          : page === "claudeCode" ? "claude-code-main"
          : page === "tokens" ? "tokens-main"
            : page === "dreamSkin" ? "dream-skin-main"
              : page === "sessions" ? "sessions-main"
              : page === "codexConfig" ? codexConfigStyles.main : undefined}>
          {!['settings', 'tokens', 'dreamSkin', 'codexGui', 'coze', 'logDiagnostics', 'downloads', 'lounge', 'browser',
            'remoteDesktop', 'portMappings', 'ports', 'android-display', 'tablet-display', 'ssh', 'discovery', 'mailbox', 'mind-map', 'webhooks',
            'notes', 'boards', 'workbooks', 'presentations']
            .includes(page) && (
          <>
          {isAccountManagementPage(page) ? (
            <AccountManagementToolbar section={page} onSectionChange={setPage} t={t}
              statusControls={<>
                <ChatGptUpdateButton onSelect={setChatGptUpdate} t={t} />
                <CodexConnectionControl blocked={proxyControlsBusy} onOperationChange={setChatGptOperation}
                  notify={notify} t={t} />
                <ProxyStatusControls manager={providerManager} controlsBusy={proxyControlsBusy}
                  onOpenSettings={() => setShowProxySettings(true)}
                  startDisabledReason={proxyStartDisabledReason} t={t} />
              </>}
              proxyRunning={proxyRunning}
              summary={(
                <TokenUsageHeatmap active={proxyRunning} weeks={tokenUsagePreferences.weeks}
                  refreshSeconds={tokenUsagePreferences.refreshSeconds} language={language} t={t}
                  providers={providerManager.providers} />
              )}
              sharedActions={<>
                {page !== "claudeCode" && <>{chatGptActionMenu}{proxyTopbarActions}</>}
                {accountToolbox}
              </>}>
              {page === "accounts" && <>
                {computers.identity && computers.current && computers.workspaceHost
                  && computers.workspaceHost.deviceId !== computers.localDevice?.deviceId && (
                  <RemoteAntigravityAccounts identity={computers.identity} device={computers.workspaceHost}
                    key={JSON.stringify([computers.identity, computers.workspaceHost.deviceId])}
                    privacyMode={privacyMode.enabled} />
                )}
                <AddOfficialAccountButton label={t("actions.addAccount")} onSelect={openLogin} />
                {refreshActionMenu}
                {officialAccountActions}
              </>}
              {page === "providers" && <div id="provider-topbar-actions" className="provider-topbar-action-slot" />}
              {page === "claudeCode" && <div id="third-party-apps-topbar-actions" />}
            </AccountManagementToolbar>
          ) : (
          <header data-tauri-drag-region className={`topbar${
            page === "codexConfig" ? ` ${codexConfigStyles.topbar}` : ""
          }`}>
              <div className={page === "skills" ? "skills-market-heading"
                : page === "codexConfig" ? codexConfigStyles.heading : undefined}>
                <span className="eyebrow">{dashboardEyebrow(page, t)}</span>
                <div className={page === "skills" ? "skills-market-title-row" : undefined}>
                  <h1>{dashboardTitle(page, t, {
                    accountCount: manager.accounts.length,
                    providerCount: providerManager.providers.length,
                  })}</h1>
                  {page === "skills" && <div id="skills-market-tabs" className="skills-market-tabs-slot" />}
                  {page === "codexConfig" && <p className={codexConfigStyles.subtitle}>
                    {uiText("client.desktopMisc.manageCodexConfigTomlSettings", {}, language)}
                  </p>}
                </div>
              </div>
            {page === "totp" && <div className="topbar-actions">
              <TotpCloudSyncSwitch t={t} authenticated={cloud.state.authenticated}
                enabled={totpManager.cloudSyncEnabled} loading={totpManager.syncing}
                onChange={totpManager.setCloudSyncEnabled} />
            </div>}
            {page === "skills" && (
              <div id="skills-market-topbar-actions" className="topbar-actions skills-market-topbar-actions" />
            )}
            {page === "codexConfig" && (
              <div id={CODEX_CONFIG_TOPBAR_ID} className={codexConfigStyles.topbarHost} />
            )}
            {page === "sessions" && <div id="codex-thread-topbar-actions" className="topbar-actions" />}
            {page === "systemPrompts" && (
              <div id="system-prompt-topbar-actions" className="topbar-actions" />
            )}
          </header>
          )}
          {page === "accounts" && accountDisplayMode.displayMode === "cards" && (
            <div className="account-card-toolbar-row">
              <div id="account-card-topbar-controls" className="account-card-topbar-controls" />
            </div>
          )}
          </>
          )}

          <RetainedView active={page === 'boards'} key={'boards:' + boards.options.scope}>
            <BoardsPage library={boards} onBack={() => setPage('discovery')} />
          </RetainedView>
          <RetainedView active={page === 'notes'} key={'notes:' + notes.options.scope}>
            <NotesPage library={notes} nativeDrop={noteDrop} onBack={() => setPage('discovery')}
              downloads={{ owner: downloadOwner || LOCAL_DOWNLOAD_OWNER,
                open: () => { setDownloadsFromNotes(true); setPage('downloads'); } }} />
          </RetainedView>
          <RetainedView active={page === 'workbooks'} key={'workbooks:' + notes.options.scope}>
            <WorkbooksPage library={workbooks}
              onBack={() => setPage('discovery')} />
          </RetainedView>
          <RetainedView active={page === 'presentations'} key={'presentations:' + notes.options.scope}>
            <PresentationPage scope={notes.options.scope} onBack={() => setPage('discovery')} />
          </RetainedView>
          {(page === 'mind-map' || (page === 'browser' && browserReturnPage === 'mind-map')) &&
            <MindMapPage key={mindMap.options.scope} library={mindMap} active={page === 'mind-map'}
            downloadOwner={downloadOwner || LOCAL_DOWNLOAD_OWNER}
            nativeDrop={isDesktopApp ? desktopMapDrop : undefined}
            originalImages={!computers.current} html={browserDocument(mapScriptUrl)}
            onBack={() => setPage('discovery')} />}
          {page === "totp" && <TotpPage accounts={manager.accounts}
            binding={totpBinding} manager={totpManager} t={t} />}
          {(page === 'mailbox' || (page === 'browser' && browserReturnPage === 'mailbox')) &&
            <div style={{ display: page === 'mailbox' ? 'contents' : 'none' }}>
            <DesktopMailbox key={JSON.stringify([cloud.state.baseUrl, cloud.state.userId])} mailbox={mailbox}
            active={page === 'mailbox'}
            userId={cloud.state.authenticated ? cloud.state.userId : null} baseUrl={cloud.state.baseUrl}
            onSignIn={() => setShowCloudLogin(true)} onBack={() => setPage('discovery')}
            onOpenBrowser={() => setBrowserReturnPage('mailbox')} /></div>}
          {page === "downloads" && <DownloadsPage auth={cloud.state}
            onBack={downloadsFromNotes ? () => setPage('notes') : undefined}
            onOpenMap={read => { mindMap.openDownload(read); setPage('mind-map'); }} />}
          {page === "discovery" && <DiscoveryPage pins={discoveryPins} onOpen={setPage} t={t}
            webhookPending={webhookPending} />}
          {page === "webhooks" && <Suspense fallback={null}>
            <DesktopWebhooks computers={computers} client={webhooks} onBack={() => setPage("discovery")}
              onOpenThread={target => setThreadRequest({
                ...target, requestId: `webhook-${++threadRequestNumber.current}`,
              })} />
          </Suspense>}
          <RetainedView active={page === "remoteDesktop"} key={JSON.stringify(computers.identity)}>
            <Suspense fallback={null}>
              <DesktopRemoteDesktopPage computers={computers} />
            </Suspense>
          </RetainedView>
          {page === "portMappings" && <PortMappingsPage key={JSON.stringify(computers.identity)} computers={computers} />}
          {tabletDisplayAvailable && page === "tablet-display" && <Suspense fallback={null}>
            <DesktopTabletDisplayPage computers={computers} onBack={() => setPage("discovery")} />
          </Suspense>}
          {page === "android-display" && <Suspense fallback={null}>
            <DesktopAndroid computers={computers} host={toolHost} selection={androidHost}
              onBack={() => setPage("discovery")}
              onActivate={() => setPage("android-display")} />
          </Suspense>}
          {page === "ports" && <DesktopPorts computers={computers} host={toolHost}
            onBack={() => setPage("discovery")} />}
          <RetainedView active={page === "ssh"} scope={JSON.stringify([computers.identity, computers.current?.deviceId])}>
            <Suspense fallback={null}>
              <DesktopSshPage active={page === "ssh"} identity={computers.identity} computers={computers} hosts={sshHosts} />
            </Suspense>
          </RetainedView>
          <RetainedView active={page === "browser"}>
            <BrowserPage onReferenced={() => setPage("codexGui")} language={language} active={page === "browser"}
              returnTo={browserReturnPage} onClose={() => setPage(browserReturnPage ?? 'codexGui')}
              sidebarToggle={sidebarToggle} tabBarHost={browserTabBarHost}
              detachedWindowControls={target => <WindowControls target={target} onError={notify} t={t} />}
              windowControls={page === "browser" && NATIVE_WINDOW_CONTROLS_ENABLED
                && <WindowControls onError={notify} t={t} />}
              homeBaseUrl={cloud.state.baseUrl?.trim() || DEFAULT_CLOUD_BASE_URL}
              homeTransport={nativeBrowserHomeTransport} />
          </RetainedView>
          {(page === 'lounge' || (page === 'browser' && browserReturnPage === 'lounge')) &&
            <LoungePage active={page === 'lounge'} controller={lounge.controller} onLogin={openCloudLogin}
            messageTarget={loungeMessageTarget}
            onAssistance={isDesktopApp ? assistanceStore.request : undefined} />}
          <RetainedView active={page === "logDiagnostics"}
            key={JSON.stringify([computers.identity, computers.current?.deviceId])}>
            <LogDiagnosticsPage activeTab={diagnosticsTab} onTabChange={setDiagnosticsTab} language={language} t={t}
              onOpenCleanup={hasLocalBackend ? () => {
                setCleanupOpen("proxyHistory");
                setPage("settings");
              } : undefined}
              onExportLogs={() => void exportLogs()} exportingLogs={exportingLogs} />
          </RetainedView>
          <section className="page-panel" hidden={page !== "dreamSkin"}>
            {page === "dreamSkin" && <MemoDreamSkinPage t={t} notify={notify} />}
          </section>
          <section id="account-panel-claudeCode" className="page-panel third-party-apps-page-panel"
            role="tabpanel" aria-labelledby="account-section-claudeCode" hidden={page !== "claudeCode"}>
            <RetainedView active={page === "claudeCode"}>
              <MemoThirdPartyAppsPage
                settings={thirdPartyAppIntegration.settings}
                saving={thirdPartyAppIntegration.saving}
                proxyBusy={providerManager.proxyBusy}
                proxyRunning={Boolean(providerManager.localProxy?.running)}
                proxyStartDisabledReason={proxyStartDisabledReason}
                hasProxyTarget={Boolean(activeProvider || activeAccount?.official)}
                busy={thirdPartyAppIntegration.busy}
                onEnabledChange={thirdPartyAppIntegration.changeEnabled}
                onWriteCodexChange={thirdPartyAppIntegration.changeWriteCodex}
                onStartProxy={() => void providerManager.startProxy()}
                onOpenAccounts={() => setPage("accounts")}
                onOpenProviders={() => setPage("providers")}
                notify={notify}
                onAppChange={thirdPartyAppIntegration.changeApp}
                onSubagentModelChange={thirdPartyAppIntegration.changeSubagentModel}
                subagentModels={thirdPartySubagentModels}
                subagentModel={thirdPartySubagentModel}
                onLaunch={(appId) => void thirdPartyAppIntegration.launch(appId)}
                onRestart={(appId) => void thirdPartyAppIntegration.restart(appId)}
                t={t}
              />
            </RetainedView>
          </section>
          <section className={`page-panel ${codexConfigStyles.panel}`} hidden={page !== "codexConfig"}>
            <CodexConfigPage active={page === "codexConfig"} homeKey={manager.info?.codexHome} />
          </section>
          <section className="page-panel" hidden={page !== "settings"}>
            <RetainedView active={page === "settings"}>
            <MemoSettingsPage providers={providerManager.providers} onHelp={openHelp}
              cleanupOpen={!!cleanupOpen} onCleanupOpenChange={setCleanupOpen}
              onBackToProxy={cleanupOpen === "proxyHistory" ? openProxySessions : undefined}
              cloudIdentity={cloud.state.authenticated && <CloudAccountIdentity controller={lounge.controller}
                email={cloud.state.userEmail ?? ''} onDetails={openCloudAccount} />}
              info={manager.info} autoRefreshEnabled={autoRefresh.enabled}
              autoUpdateEnabled={appUpdate.autoUpdateEnabled}
              onAutoUpdateChange={appUpdate.setAutoUpdateEnabled}
              launchAtStartupEnabled={launchAtStartup.enabled}
              launchAtStartupLoading={launchAtStartup.loading}
              onLaunchAtStartupChange={changeLaunchAtStartup}
              closeToTrayEnabled={closeToTray.enabled}
              closeToTrayLoading={closeToTray.loading}
              onCloseToTrayChange={changeCloseToTray}
              autoRefreshSeconds={autoRefresh.seconds} onEnabledChange={autoRefresh.setEnabled}
              onSecondsChange={autoRefresh.updateSeconds}
              currentAutoRefreshTarget={currentAutoRefreshTarget}
              accountAutoRefreshEnabled={accountAutoRefresh.enabled}
              accountAutoRefreshSeconds={accountAutoRefresh.seconds}
              onAccountAutoRefreshEnabledChange={accountAutoRefresh.setEnabled}
              onAccountAutoRefreshSecondsChange={accountAutoRefresh.updateSeconds}
              themeColor={themeColor.color} themeColorLoading={themeColor.loading}
              onThemeColorChange={changeThemeColor}
              themeMode={themeMode.mode} onThemeModeChange={themeMode.setMode}
              cloudBaseUrl={cloud.state.baseUrl ?? ""}
              cloudBaseUrlLoading={cloud.loading}
              cloudAuthenticated={cloud.state.authenticated}
              showCustomCloudServer={showCustomCloudServer}
              onCloudBaseUrlSave={saveCloudBaseUrl}
              totpCloudSyncEnabled={totpManager.cloudSyncEnabled}
              totpCloudSyncLoading={totpManager.syncing}
              onTotpCloudSyncChange={totpManager.setCloudSyncEnabled}
              floatingBubbleEnabled={floatingBubble.enabled}
              floatingBubbleLoading={floatingBubble.loading} onFloatingBubbleChange={changeFloatingBubble}
              bubbleResetDisplay={bubbleResetDisplay.display} bubbleResetDisplayLoading={bubbleResetDisplay.loading}
              onBubbleResetDisplayChange={changeBubbleResetDisplay}
              bubbleStyle={bubbleStyle.style} bubbleStyleLoading={bubbleStyle.loading}
              onBubbleStyleChange={changeBubbleStyle}
              privacyModeEnabled={privacyMode.enabled} privacyModeLoading={privacyMode.loading}
              onPrivacyModeChange={changePrivacyMode}
              hideAccountNotes={privacyMode.hideAccountNotes}
              onHideAccountNotesChange={changeHideAccountNotes}
              accountDisplayMode={accountDisplayMode.displayMode}
              onAccountDisplayModeChange={accountDisplayMode.setDisplayMode}
              navigationStyle={navigationStyle.style}
              onNavigationStyleChange={navigationStyle.setStyle}
              tokenUsageWeeks={tokenUsagePreferences.weeks}
              tokenUsageRefreshSeconds={tokenUsagePreferences.refreshSeconds}
              codexUsageSummaryEnabled={tokenUsagePreferences.codexSummaryEnabled}
              tokenUsagePreferencesLoading={tokenUsagePreferences.loading}
              sseIdleTimeout={sseIdleTimeout}
              proxyTransport={proxyTransport}
              responseHeaderTimeout={responseHeaderTimeout}
              upstream429RetryTimeoutSeconds={upstream429RetryTimeout.timeoutSeconds}
              upstream429RetryTimeoutLoading={upstream429RetryTimeout.loading}
              onUpstream429RetryTimeoutChange={upstream429RetryTimeout.update}
              autoDisableStatusCodes={autoDisableStatusCodes}
              autoDisableStatusCodesLoading={autoDisableStatusCodesLoading}
              onAutoDisableStatusCodesChange={changeAutoDisableStatusCodes}
              showUsageNetworkErrors={showUsageNetworkErrors}
              showUsageNetworkErrorsLoading={showUsageNetworkErrorsLoading}
              onShowUsageNetworkErrorsChange={changeShowUsageNetworkErrors}
              webProxyPort={webProxyPort}
              webProxyListenOnAllInterfaces={webProxyListenOnAllInterfaces}
              webProxyPortLoading={webProxyPortLoading}
              onWebProxyPortChange={changeWebProxyPort}
              onWebProxyListenOnAllInterfacesChange={changeWebProxyListenOnAllInterfaces}
              onCopyWebProxyLanApiKey={copyWebProxyKey}
              onOpenWebVersion={openWebVersion}
              networkProxy={networkProxy}
              networkProxyLoading={networkProxyLoading}
              onNetworkProxySave={saveNetworkProxy}
              onTokenUsageWeeksChange={tokenUsagePreferences.updateWeeks}
              onTokenUsageRefreshSecondsChange={tokenUsagePreferences.updateRefreshSeconds}
              onCodexUsageSummaryEnabledChange={tokenUsagePreferences.updateCodexSummaryEnabled}
              codexHomes={codexHome.homes}
              codexHomePresets={codexHome.presets}
              codexHomeLoading={codexHome.loading}
              onAddCodexHome={codexHome.addEmpty}
              onAddCodexHomePath={(path) => void codexHome.addPath(path)}
              onChooseNewCodexHome={() => void codexHome.chooseNew()}
              onCodexHomePathChange={codexHome.changePath}
              onCommitCodexHomePath={(id) => void codexHome.commitPath(id)}
              onChooseCodexHome={(id) => void codexHome.chooseFor(id)}
              onCodexHomeEnabledChange={(id, enabled) => void codexHome.setEnabled(id, enabled)}
              onRemoveCodexHome={(id) => void codexHome.remove(id)}
              onOpenCodexHome={openCodexHome} language={language}
              onExportLogs={() => void exportLogs()} exportingLogs={exportingLogs}
              onLanguageChange={setLanguage} t={t} />
            </RetainedView>
          </section>
          <section className="page-panel" hidden={page !== "skills"}>
            <RetainedView active={page === "skills"}>
            <MemoSkillsMarketPage active={page === "skills"} baseUrl={cloud.state.baseUrl}
              authenticated={cloud.state.authenticated} currentUserId={cloud.state.userId}
              onLogin={openCloudLogin} notify={notify} t={t} />
            </RetainedView>
          </section>
          <section className="page-panel sessions-page-panel" hidden={page !== "sessions"}>
            {page === "sessions" && <MemoCodexThreadsPage language={language} notify={notify} />}
          </section>
          <CozeTab active={page === "coze"} />
          <section className={codexGuiStyles.panel} hidden={page !== "codexGui"}>
            <RetainedView active={page === "codexGui" || acceptReference || !!toolDeviceId}
              scope={JSON.stringify([cloud.state.authenticated, cloud.state.baseUrl, cloud.state.userId,
                manager.info?.codexHome])}>
            <GuiWorkspace acceptBrowserAnnotation={page === "browser" || page === "providers"}
              acceptReference={acceptReference} active={page === "codexGui"} computers={computers}
              onSshHost={sshHosts.report}
              sshDeviceId={sshHosts.requestedId} notificationTarget={notificationTarget}
              toolDeviceId={toolDeviceId} onToolHost={setToolHost}
              plugins={{ baseUrl: cloud.state.baseUrl, authenticated: cloud.state.authenticated,
                currentUserId: cloud.state.userId, onLogin: openCloudLogin, notify, t }}
              windowControls={NATIVE_WINDOW_CONTROLS_ENABLED && <WindowControls onError={notify} t={t} />}
              accounts={manager.accounts}
                privacyMode={privacyMode.enabled}
                providers={providerManager.providers}
                loading={manager.loading || providerManager.loading} />
            </RetainedView>
          </section>
          <section className="page-panel" hidden={page !== "systemPrompts"}>
            {page === "systemPrompts" && (
              <MemoSystemPromptPage
                filterEnabled={providerManager.localProxy?.systemPromptFilterEnabled ?? false}
                filterRules={providerManager.localProxy?.systemPromptFilterRules ?? []}
                injectionEnabled={providerManager.localProxy?.systemPromptInjectionEnabled ?? false}
                injectionPrompts={providerManager.localProxy?.systemPromptInjectionPrompts ?? []}
                loading={providerManager.loading || providerManager.proxyBusy}
                onFilterEnabledChange={(enabled) => void providerManager.setSystemPromptFilter(enabled)}
                onFilterRulesChange={providerManager.saveSystemPromptFilterRules}
                onInjectionEnabledChange={(enabled) => void providerManager.setSystemPromptInjection(enabled)}
                onInjectionPromptsChange={providerManager.saveSystemPromptInjectionPrompts}
                t={t}
              />
            )}
          </section>
          <section id="account-panel-providers" className="page-panel providers-page-panel"
            role="tabpanel" aria-labelledby="account-section-providers" hidden={page !== "providers"}>
            <RetainedView active={page === "providers"}>
            <MemoProvidersPage providers={providerManager.providers}
              aggregateApis={providerManager.aggregateApis} providerGroups={managedAccountGroups}
              accounts={manager.accounts}
              active={page === "providers"}
              loading={providerManager.loading}
              busyProviderId={providerManager.busyProviderId} saving={providerManager.saving}
              localProxy={providerManager.localProxy} proxyBusy={providerManager.proxyBusy}
              proxyStartDisabledReason={proxyStartDisabledReason}
              onStartProxy={() => void providerManager.startProxy()}
              onSave={providerManager.saveProvider}
              onSaveAggregateApi={providerManager.saveAggregateApi}
              onRefreshAggregateApis={providerManager.refreshAggregateApis}
              onSwitchAggregateApi={providerManager.switchAggregateApi}
              onDeleteAggregateApi={providerManager.deleteAggregateApi}
              onSwitch={switchProvider} onDeactivate={providerManager.cancelProviderUse}
              onSwitchGroup={switchProviderGroup}
              onSwitchModel={switchProviderModel}
              onModelControlChange={setProviderModelControl}
              onGroupChange={providerManager.changeProviderGroup}
              onGroupChangeMany={providerManager.changeProviderGroups}
              onProviderGroupsChange={saveProviderGroups}
              onChangeGroupMembers={changeGroupMembers}
              onAutoSwitchChange={providerManager.setProviderAutoSwitch}
              onDelete={deleteProvider}
              onDeleteMany={providerManager.deleteProviders}
              onImageModelChange={providerManager.setProxyImageModel}
              onOpenFingerprint={openProviderFingerprint}
              displayMode={accountDisplayMode.displayMode}
              privacyMode={privacyMode.enabled}
              tokenUsageRefreshSeconds={tokenUsagePreferences.refreshSeconds}
              language={language} t={t} />
            </RetainedView>
          </section>
          <section className="page-panel token-dashboard-page" hidden={page !== "tokens"}>
            <TokenUsagePanel active={page === "tokens"} dark={themeMode.mode === "dark"} language={language}
              themeColor={themeColor.color}
              weeks={tokenUsagePreferences.weeks}
              refreshSeconds={tokenUsagePreferences.refreshSeconds}
              onWeeksChange={tokenUsagePreferences.updateWeeks}
              preferencesLoading={tokenUsagePreferences.loading} embedded />
          </section>
          <section id="account-panel-accounts" className="page-panel accounts-page-panel"
            role="tabpanel" aria-labelledby="account-section-accounts" hidden={page !== "accounts"}>
            <RetainedView active={page === "accounts"}>
            <MemoAccountsPage active={page === "accounts"} antigravity={antigravity}
              proxySpeedControl={proxySpeedControl}
              accounts={manager.accounts}
              accountGroups={managedAccountGroups}
              providers={providerManager.providers}
              loading={manager.loading}
              busyAccountId={manager.busyAccountId} onAdd={openLogin}
              localProxy={providerManager.localProxy} proxyBusy={providerManager.proxyBusy}
              onSwitch={switchAccount}
              onDeactivate={(id) => void manager.deactivateAccount(id)}
              onCopyAuthJson={manager.copyAuthJson}
              onRefresh={refreshUsage}
              onRefreshAllUsage={() => { void manager.refreshAll(); void antigravity.refreshAll(); }}
              refreshingAllUsage={manager.refreshingAll || antigravity.busy}
              onDelete={deleteAccount}
              onConsumeQuotaMany={manager.consumeAccountsQuota}
              onDeleteMany={manager.deleteAccounts}
              onEnableMany={manager.enableAutoSwitchAccounts}
              onDisableMany={manager.disableAutoSwitchAccounts}
              onAccountGroupChange={changeAccountGroup}
              onAutoSwitchEnabledChange={setAccountAutoSwitchEnabled}
              autoSwitchBusyAccountId={manager.autoSwitchBusyAccountId}
              onAutoSwitchPriorityChange={manager.setAutoSwitchPriority}
              autoSwitchPriorityBusyAccountId={manager.autoSwitchPriorityBusyAccountId}
              onAutoSwitchThresholdChange={manager.setAutoSwitchThreshold}
              autoSwitchThresholdBusyAccountId={manager.autoSwitchThresholdBusyAccountId}
              onGlobalAutoSwitchThresholdChange={providerManager.setProxyGlobalThreshold}
              onSaveNote={saveAccountNote}
              onLoadAccountDetails={manager.refreshAccountDetails}
              resetCredits={resetCredits.states}
              onLoadResetCredits={loadResetCredits}
              onUseResetCredit={(id) => void useResetCredit(id)}
              resetCreditBusyAccountId={resetCreditBusyAccountId}
              onOpenaiAuthAccountChange={providerManager.setProxyOpenaiAuthAccount}
              onOpenFingerprint={openAccountFingerprint}
              onConcurrentRoutingChange={providerManager.setProxyConcurrentRouting}
              privacyMode={privacyMode.enabled}
              privacyModeLoading={privacyMode.loading}
              onPrivacyModeChange={(enabled) => void privacyMode.setEnabled(enabled)}
              hideAccountNotes={privacyMode.hideAccountNotes}
              showUsageNetworkErrors={showUsageNetworkErrors}
              displayMode={accountDisplayMode.displayMode}
              tokenUsageRefreshSeconds={tokenUsagePreferences.refreshSeconds}
              language={language} t={t} />
            </RetainedView>
          </section>
        </main>

        {!showLogin && !showCloudLogin && !manager.loading && !totpManager.syncing
          && <AccountBindingDialog prompt={totpBinding.prompt} privateMode={privacyMode.enabled} />}
        {chatGptUpdate && <ChatGptUpdateDialog update={chatGptUpdate} onClose={() => setChatGptUpdate(null)}
          onQueued={() => { setChatGptUpdate(null); setPage("downloads"); }} t={t} />}
        <InstallerReadyPrompt owner={LOCAL_DOWNLOAD_OWNER} openInstaller={isDesktopApp ? {
          open: openDesktopDownload, title: t("chatGptUpdate.downloaded"),
          description: t("chatGptUpdate.openPrompt"), label: t("chatGptUpdate.open"),
        } : undefined} />
        <HelpAssistant language={language} page={page} onOpenCodex={() => setPage("codexGui")} />
        <PetGate language={language} onOpen={target => setThreadRequest({
          ...target, requestId: `task-pet-${++threadRequestNumber.current}`,
        })}
          onError={() => notify(t('companionPet.windowError'))} />
        <ModelFingerprintWorkbench
          open={fingerprintTargets.length > 0}
          initialTargets={fingerprintTargets}
          availableTargets={fingerprintAvailableTargets}
          providers={providerManager.providers}
          t={t}
          onClose={() => setFingerprintTargets([])} />

        {showLogin && loginSource === "antigravity" && <AntigravityAccountModal transport={localAntigravityAccounts}
          onClose={() => setShowLogin(false)} onSaved={() => {
            setShowLogin(false);
            antigravity.reload();
            void providerManager.reload();
            notify(uiText("client.antigravity.saved"));
          }} />}
        {showLogin && loginSource === "claudeCode" && <ClaudeAccountModal transport={localClaudeAccounts}
          onClose={() => setShowLogin(false)} onSaved={() => {
            setShowLogin(false); void manager.reload(); notify(uiText("client.officialAccounts.saved"));
          }} />}
        {showLogin && loginSource === "codex" && <LoginModal
          onClose={() => setShowLogin(false)} onWebSession={startWebSessionLogin}
          onStart={startLogin}
          onImport={importAccountJson} onImportClipboard={importAccountJsonFromClipboard}
          onImportText={manager.importAccountJsonFromClipboard} t={t} />}
        {showMenuSearch && <MenuSearchModal items={menuItems.search} onClose={() => setShowMenuSearch(false)}
          onSelect={(action) => {
            setShowMenuSearch(false);
            handleSystemMenuAction(action as SystemMenuAction);
          }} t={t} />}
        {showCloudLogin && <CloudLoginModal loading={cloud.loading} onClose={() => {
          setShowCloudLogin(false);
          setCloudSessionExpired(false);
        }}
          sendingRegistrationCode={cloud.sendingRegistrationCode} onLogin={loginCloudAccount}
          onForgotPassword={openCloudPasswordReset} onRegister={registerCloudAccount}
          onSendRegistrationCode={cloud.sendRegistrationCode} sessionExpired={cloudSessionExpired}
          language={language} t={t} />}
        {showCloudAccount && cloud.state.authenticated && <CloudAccountModal
          loungeController={lounge.controller}
          email={cloud.state.userEmail} baseUrl={cloud.state.baseUrl}
          changingPassword={cloud.changingPassword} onChangePassword={cloud.changePassword}
          onClose={() => setShowCloudAccount(false)} onOpenPasswordReset={() => {
            setShowCloudAccount(false);
            openCloudPasswordReset();
          }} t={t} />}
        {showHelp && <HelpModal onClose={() => setShowHelp(false)} faq={faqs.map((item) => ({
            id: item.id,
            question: language === "zh" ? item.questionZh : item.questionEn,
            answer: language === "zh" ? item.answerZh : item.answerEn,
          }))} t={t} />}
        {showAbout && <AboutModal logoUrl={APP_LOGO_URL} onClose={() => setShowAbout(false)}
          onOpenRepository={openRepository} onUpdate={openHelpUpdate}
          onFeedback={() => setShowFeedback(true)} version={manager.info?.version ?? "0.1.0"}
          versionState={helpVersionState} t={t} />}
        {showFeedback && <FeedbackModal signedInEmail={cloud.state.authenticated ? cloud.state.userEmail : null}
          onClose={() => setShowFeedback(false)} onSubmit={sendFeedback} t={t} />}
        {availableUpdate && showUpdatePrompt && <UpdateModal update={availableUpdate}
          onClose={() => setShowUpdatePrompt(false)}
          onDownload={() => void downloadUpdate(availableUpdate, true)}
          onInstall={() => void installUpdate()} downloading={downloadingUpdate}
          downloadRequested={installAfterDownloadRequested} downloaded={updateDownloaded}
          checking={appUpdate.checkingBeforeInstall} installing={installingUpdate}
          progress={updateDownloadProgress} error={updateInstallError} t={t} />}
        <ProxySettingsModal open={showProxySettings} proxy={providerManager.localProxy}
          loading={proxyControlsBusy}
          onClose={() => setShowProxySettings(false)}
          onSave={providerManager.setProxyListenOnAllInterfaces}
          notify={notify} t={t} />
        <NetworkProxySettingsModal open={showNetworkProxy} value={networkProxy}
          loading={networkProxyLoading} onSave={saveNetworkProxy}
          onClose={() => setShowNetworkProxy(false)} t={t} />
        <CcSwitchImportModal request={ccSwitchImport.request} saving={ccSwitchImport.saving}
          onCancel={() => void ccSwitchImport.cancel()}
          onConfirm={(name) => void ccSwitchImport.confirm(name)} t={t} />
        <ProxyProgressModal progress={providerManager.proxyStartProgress}
          phaseKeys={PROXY_START_PHASE_KEYS} titleKey="providers.proxy.startProgressTitle"
          fileLabelKey="providers.proxy.startProgressFiles"
          hintKey="providers.proxy.startProgressHint" t={t} />
        <ProxyProgressModal progress={providerManager.proxyStopProgress}
          phaseKeys={PROXY_STOP_PHASE_KEYS} titleKey="providers.proxy.stopProgressTitle"
          fileLabelKey="providers.proxy.stopProgressFiles"
          hintKey="providers.proxy.stopProgressHint" t={t} />
        {toast && <div className="toast"><Check size={17} />{toast}</div>}
      </div>
      {isDesktopApp && <RemoteAssistance auth={cloud.state} onLogin={openCloudLogin} />}
      </MappingSessions>
      </DesktopOpenProvider>
      </BrowserNavigationProvider>
      </DiscoveryReferenceProvider>
    </ConfigProvider>
    </BookmarkProvider></RecentWorkbooksContext.Provider></ExtensionMarketContext.Provider>
  );
}
