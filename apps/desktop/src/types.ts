export interface UsageWindow {
  usedPercent: number;
  remainingPercent: number;
  resetsAt?: number | null;
  windowMinutes?: number | null;
}

export interface UsageSummary {
  primary?: UsageWindow | null;
  secondary?: UsageWindow | null;
  credits?: CreditsSnapshot | null;
  apiExpiresAt?: string | null;
  plan?: string | null;
  fetchedAt?: string | null;
  error?: string | null;
}

export interface CreditsSnapshot {
  hasCredits: boolean;
  unlimited: boolean;
  balance: string | null;
}

export interface Account {
  accountSource?: string;
  id: string;
  email: string;
  group: string;
  note: string;
  expiresAt: string;
  privateDetails: AccountPrivateDetails;
  plan: string;
  accountId?: string | null;
  active: boolean;
  autoSwitchEnabled: boolean;
  autoSwitchPriority: number;
  autoSwitchThreshold: number;
  localProxyCompatible: boolean;
  directSwitchCompatible: boolean;
  agentIdentity: boolean;
  official: boolean;
  metadataEditable: boolean;
  usage: UsageSummary;
}

export interface AccountPrivateDetails {
  alias?: string;
  password: string;
  phoneNumber: string;
  totpSecret: string;
}

export interface AccountDetailsDraft {
  note: string;
  expiresAt: string;
  privateDetails: AccountPrivateDetails;
}

export interface ResetCredit {
  issuedAt?: string | null;
  expiresAt?: string | null;
}

export interface AutoResetSettings {
  enabled: boolean;
  accountIds: string[] | null;
  maxCards: number;
  reserveCards: number;
}

export interface ResetCreditsSummary {
  credits: ResetCredit[];
}

export type ResetCreditsLoadState =
  | { status: "loading"; fetchedAt?: string }
  | { status: "loaded"; data: ResetCreditsSummary; fetchedAt: string }
  | { status: "error"; error: string; fetchedAt?: string };

export interface AppInfo {
  codexHome: string;
  authPath: string;
  configPath: string;
  accountStore: string;
  providerStore: string;
  version: string;
}

export type ProviderApiFormat = "openaiResponses" | "openaiChat" | "anthropicMessages" | "geminiGenerateContent";
export type ModelApiFormats = Record<string, ProviderApiFormat>;
export type ProviderKind = "custom" | "openai";
export type ProviderBalancePlatform = "newApi" | "sub2Api" | "deepSeek" | "codexSwitch";
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent";
export type ModelReasoningEfforts = Record<string, ReasoningEffort[]>;
export type ModelContextWindows = Record<string, number>;
export type ModelTokenCosts = Record<string, number>;

export interface ProviderRequestOptions {
  useFullUrl: boolean;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface Provider {
  balanceScript?: import('../../../shared/provider-market/types').MarketBalanceQuery | null;
  marketSource?: import('../../../shared/provider-market/pageLink').ProviderMarketSource | null;
  requestOptions?: ProviderRequestOptions | null;
  id: string;
  kind: ProviderKind;
  name: string;
  group: string;
  baseUrl: string;
  model: string;
  models: string[];
  modelReasoningEfforts: ModelReasoningEfforts;
  modelContextWindows: ModelContextWindows;
  modelApiFormats: ModelApiFormats;
  modelTokenCosts?: ModelTokenCosts;
  imageInputModels: string[];
  imageInputModelsConfigured: boolean;
  imageUploadEnabled?: boolean;
  contextWindow?: number | null;
  modelSelectionControlledByCodex: boolean;
  fastModeEnabled: boolean;
  apiFormat: ProviderApiFormat;
  active: boolean;
  autoSwitchEnabled: boolean;
  hasApiKey: boolean;
  supportsDirectSwitch: boolean;
  balancePlatform?: ProviderBalancePlatform | null;
  balanceQueryUrl?: string | null;
  balanceQueryUsesApiKey: boolean;
  hasBalanceQueryToken: boolean;
  walletQueryUrl?: string | null;
  hasWalletQueryToken: boolean;
  walletUsername?: string | null;
  hasWalletLoginCredentials: boolean;
}

export type ModelFingerprintSampleState = "queued" | "waiting" | "streaming" | "complete" | "truncated" | "failed";
export type ModelFingerprintDecision = "scored" | "partial" | "unscorable" | "not_model";
export type ModelFingerprintProbabilityStatus = "unavailable" | "reference_calibrated";

export interface ModelFingerprintSample {
  state: ModelFingerprintSampleState;
  count: number;
  expectedCount: number;
  firstByteMs: number | null;
  responseModel: string | null;
  error: string | null;
}

export interface ModelFingerprintCandidate {
  model: string;
  displayName: string;
  family: string;
  familyName: string;
  score: number;
  probability: number | null;
}

export interface ModelFingerprintAnalysis {
  decision: ModelFingerprintDecision;
  prediction: string;
  predictionName: string;
  familyPrediction: string;
  familyPredictionName: string;
  candidates: ModelFingerprintCandidate[];
  rankingScore: number | null;
  probability: number | null;
  probabilityStatus: ModelFingerprintProbabilityStatus;
  usedOutputs: number;
  evidenceLabel: string;
  evidenceReason: string;
}

export interface ModelFingerprintReport {
  providerId: string;
  providerName: string;
  model: string;
  detectorBuiltAt: string;
  samples: ModelFingerprintSample[];
  analysis: ModelFingerprintAnalysis | null;
  error: string | null;
}

export type ModelFingerprintTarget =
  | { kind: "provider"; id: string; name: string; model: string }
  | { kind: "official"; id: string; name: string; model: string };

export type ModelFingerprintRunStatus = "idle" | "running" | "complete" | "error" | "unsupported";

export interface ModelFingerprintRun {
  target: ModelFingerprintTarget;
  status: ModelFingerprintRunStatus;
  report?: ModelFingerprintReport;
  error?: string;
}

export interface ProviderInput {
  balanceScript?: import('../../../shared/provider-market/types').MarketBalanceQuery | null;
  marketSource?: import('../../../shared/provider-market/pageLink').ProviderMarketSource | null;
  clearBalanceScript?: boolean;
  requestOptions?: ProviderRequestOptions;
  id?: string;
  kind: ProviderKind;
  name: string;
  group?: string;
  baseUrl: string;
  model: string;
  models: string[];
  modelReasoningEfforts: ModelReasoningEfforts;
  modelContextWindows: ModelContextWindows;
  modelApiFormats?: ModelApiFormats;
  modelTokenCosts?: ModelTokenCosts;
  imageInputModels: string[];
  imageInputModelsConfigured?: boolean;
  imageUploadEnabled?: boolean;
  contextWindow?: number | null;
  modelSelectionControlledByCodex: boolean;
  fastModeEnabled?: boolean;
  apiKey?: string;
  apiFormat: ProviderApiFormat;
  balancePlatform?: ProviderBalancePlatform | null;
  balanceQueryUrl?: string | null;
  balanceQueryToken?: string;
  balanceQueryUsesApiKey?: boolean;
  walletQueryUrl?: string | null;
  walletQueryToken?: string;
  walletUsername?: string;
  walletPassword?: string;
}

export interface AggregateFailoverPolicy {
  routingStrategy?: "balanced" | "priority";
  recoverySuccessThreshold?: number;
  errorRateThresholdPercent?: number | null;
  errorRateMinRequests?: number;
  enabled: boolean;
  maxAttempts: number;
  failureThreshold: number;
  initialCooldownSeconds: number;
  maxCooldownSeconds: number;
  retryStatusCodes: number[];
  retryOnNetworkErrors: boolean;
  respectRetryAfter: boolean;
}

export interface AggregateMemberHealth {
  state: "healthy" | "coolingDown" | "recovering";
  consecutiveFailures: number;
  retryAfterSeconds: number;
}

export interface AggregateApi {
  id: string;
  name: string;
  model: string;
  memberProviderIds: string[];
  memberModels?: Record<string, string>;
  enabled: boolean;
  active: boolean;
  memberConversationCounts: Record<string, number>;
  failoverPolicy?: AggregateFailoverPolicy;
  memberHealth?: Record<string, AggregateMemberHealth>;
}

export interface AggregateApiInput {
  id?: string;
  name: string;
  model: string;
  memberProviderIds: string[];
  memberModels?: Record<string, string>;
  enabled: boolean;
  failoverPolicy?: AggregateFailoverPolicy;
}

export interface CcSwitchImportRequest {
  requestId: string;
  app: string;
  name: string;
  endpoint: string;
  models: string[];
  apiKeyProvided: boolean;
  balancePlatform?: ProviderBalancePlatform | null;
}

export interface ProviderBalance {
  apiAmount?: number | null;
  apiUnit: string;
  apiUnlimited: boolean;
  walletAmount?: number | null;
  walletUnit: string;
  walletError?: string | null;
  balanceItems?: ProviderBalanceItem[];
  queriedAt: number;
}

export interface ProviderBalanceItem {
  amount: number;
  unit: string;
}

export interface LocalProxyLanApiKey {
  id: string;
  name: string;
  keyPreview: string;
  enabled: boolean;
  quotaUsd: number | null;
  usedTokens: number;
  usedCostUsd: number;
  remainingUsd: number | null;
  usageIncomplete?: boolean;
  unconfirmedRequests?: number;
  usageReviewThreshold?: number;
}

export interface LocalProxyLanApiKeyInput {
  id?: string;
  name: string;
  apiKey?: string;
  enabled: boolean;
  quotaUsd: number | null;
  acknowledgeUsage?: boolean;
  usageReviewThreshold?: number;
}

export type ProxyServiceTier = "follow" | "default" | "priority" | "ultrafast";

export interface LocalProxyStatus {
  activeProviderGroup?: string | null;
  running: boolean;
  serviceTier?: ProxyServiceTier;
  fastModeEnabled: boolean;
  fastModeAvailable: boolean;
  address: string;
  port: number;
  baseUrl: string;
  autoSwitchOnQuotaExhaustion: boolean;
  concurrentAccountRoutingEnabled: boolean;
  concurrentAccountGroup?: string | null;
  customAutoSwitchPriorityEnabled: boolean;
  customAutoSwitchThresholdEnabled: boolean;
  globalAutoSwitchThreshold: number;
  autoDisableUnreachableAccounts: boolean;
  systemPromptFilterEnabled: boolean;
  systemPromptFilterRules: SystemPromptRule[];
  systemPromptInjectionEnabled: boolean;
  systemPromptInjectionPrompts: SystemPromptRule[];
  listenOnAllInterfaces: boolean;
  hasLanApiKey: boolean;
  imageGenerationAccountId?: string | null;
  imageInputTarget?: ImageModelTarget | null;
  imageOutputTarget?: ImageModelTarget | null;
  openaiAuthAccountId?: string | null;
}

export type ImageModelTarget =
  | { kind: "official"; accountId: string }
  | { kind: "provider"; providerId: string; model: string };

export type ImageRouteKind = "input" | "output";

export type LocalProxyStopPhase =
  | "stoppingClient"
  | "restoringConversations"
  | "skippingConversations"
  | "restoringConfiguration"
  | "restartingClient"
  | "complete"
  | "failed";

export interface LocalProxyStopProgress {
  phase: LocalProxyStopPhase;
  percent: number;
  processedFiles?: number | null;
  totalFiles?: number | null;
}

export type LocalProxyStartPhase =
  | "preparingClient"
  | "startingProxy"
  | "syncingConversations"
  | "restartingClient"
  | "complete"
  | "failed";

export interface LocalProxyStartProgress {
  phase: LocalProxyStartPhase;
  percent: number;
  processedFiles?: number | null;
  totalFiles?: number | null;
}

export interface ProxySession {
  id: string;
  title?: string | null;
  client: string;
  remoteAddress?: string | null;
  connectedAt: number;
  lastSeenAt: number;
  activeRequests: number;
  requestCount: number;
  provider?: string | null;
  concurrentRouted?: boolean;
  accountId?: string | null;
  accountEmail?: string | null;
  model?: string | null;
  contextTokens?: number | null;
  modelContextWindow?: number | null;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
}

export interface ProxyConversationAttachment {
  id: string;
}

export interface ProxyHeaderFields {
  requestHeaders: [string, string][];
  responseHeaders: [string, string][];
}

export interface ProxySessionHeaders extends ProxyHeaderFields {
  upstream: (ProxyHeaderFields & { statusCode: number | null })[];
}

export interface ProxySessionRequest {
    id: number;
    startedAt: number;
    statusCode?: number | null;
    statusText?: string | null;
    http?: ProxyHeaderFields & {
      method: string;
      path: string;
      protocol?: "HTTP" | "WebSocket" | null;
      clientAddress?: string | null;
      headerRevision?: number;
    } | null;
    model?: string | null;
    reasoningEffort?: string | null;
    serviceTier?: "default" | "priority" | "ultrafast" | null;
    conversation?: string | null;
    response?: string | null;
    inputAttachments?: ProxyConversationAttachment[];
    outputAttachments?: ProxyConversationAttachment[];
    responseTruncated?: boolean;
    interrupted?: boolean;
    firstResponseTimeMs?: number | null;
    firstTokenTimeMs?: number | null;
    responseTimeMs?: number | null;
    totalTokens?: number | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    reasoningTokens?: number | null;
    cachedTokens?: number | null;
}

export interface ProxySessionLatencySummary {
  estimatedCostUsd?: number | null;
  totalFirstTokenTimeMs: number;
  firstTokenRequestCount: number;
  totalFirstResponseTimeMs: number;
  requestCount: number;
  totalOutputTokens: number;
  totalOutputTimeMs: number;
  outputRequestCount: number;
}

export interface DirectConversationSyncResult {
  conversationsUpdated: number;
  rolloutFilesUpdated: number;
}

export type CodexThreadKind = "conversation" | "external" | "subagent";

export interface CodexThreadEntry {
  sessionId: string;
  sessionKind: CodexThreadKind;
  title: string;
  cwd: string;
  updatedAt: number | null;
  sizeBytes: number;
  matchExcerpt: string | null;
  accountId: string | null;
  accountEmail: string | null;
  accountActive: boolean;
}

export interface SystemPromptRule {
  name?: string;
  text: string;
  enabled: boolean;
}

export interface CodexThreadTokenTotals {
  sessionId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface CodexThreadBinEntry {
  sessionId: string;
  title: string;
  cwd: string;
  deletedAt: number | null;
  sizeBytes: number;
}

export interface CodexThreadMutationReport {
  requestedCount: number;
  affectedCount: number;
  releasedBytes: number;
  message: string;
}

export interface CodexThreadBundleItem {
  sessionId: string;
  title: string;
  cwd: string;
  updatedAt: number | null;
  sizeBytes: number;
  status: "ready" | "duplicate" | "conflict" | "invalid";
  reason: string | null;
}

export interface CodexThreadBundlePreview {
  packageVersion: number;
  exportedAt: string | null;
  totalCount: number;
  readyCount: number;
  totalSizeBytes: number;
  items: CodexThreadBundleItem[];
}

export interface CodexThreadBundleResult {
  requestedCount: number;
  completedCount: number;
  skippedCount: number;
  path: string;
  message: string;
}

export interface CodexThreadVisibilityReport {
  mode: "quick" | "deep" | "sync";
  scannedCount: number;
  rolloutCount: number;
  databaseRowCount: number;
  catalogRowCount: number;
  indexEntryCount: number;
  backupDir: string | null;
  dryRun: boolean;
  message: string;
}

export interface CodexThreadMigrationReport {
  requestedCount: number;
  migratedCount: number;
  skippedCount: number;
  message: string;
}

export type { TokenUsageEntry } from '../../../shared/token-usage/entry';

export interface AccountTokenUsageTotals {
  accountId?: string | null;
  accountEmail?: string | null;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  estimatedCost: number;
}

export interface ProviderTokenUsageTotals {
  provider: string;
  providerId?: string | null;
  todayTokens: number;
  totalTokens: number;
  todayEstimatedCost: number;
  totalEstimatedCost: number;
}

export type { DailyTokenUsage } from '../../../shared/token-usage/dailyUsage';

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseNotes?: string | null;
  releaseUrl: string;
}

export const DEFAULT_CODEX_HOME_ID = "default";
export const GUI_CODEX_HOME_ID = "codex-gui";

export interface AppSettings {
  codexHomes?: CodexHomeEntry[];
  launchAtStartup?: boolean;
  closeToTray?: boolean;
  nonProxyEnhancementsEnabled?: boolean;
  floatingBubbleEnabled: boolean;
  quotaDisplayAllAccounts?: boolean;
  privacyMode: boolean;
  hideAccountNotes: boolean;
  bubbleResetDisplay: BubbleResetDisplay;
  bubbleStyle: BubbleStyle;
  themeColor?: string | null;
  bubbleX?: number | null;
  bubbleY?: number | null;
  cloudBaseUrl?: string | null;
  showCustomCloudServer?: boolean;
  tokenUsageWeeks?: number;
  tokenUsageRefreshSeconds?: number;
  codexUsageSummaryEnabled?: boolean;
  autoDisableStatusCodes?: number[];
  upstream429RetryTimeoutSeconds?: number;
  sseIdleTimeout?: import("./api/sseIdleTimeout").SseIdleTimeoutSettings;
  proxyTransport?: import("./api/proxyTransport").ProxyTransportSettings;
  responseHeaderTimeout?: import("./api/responseHeaderTimeout").ResponseHeaderTimeoutSettings;
  showUsageNetworkErrors?: boolean;
  quotaWindowSyncEnabled?: boolean;
  gpt56SolContextWindow?: number;
  officialModelContextWindows?: Record<string, number>;
  webProxyPort?: number | null;
  webProxyListenOnAllInterfaces?: boolean;
  networkProxy?: NetworkProxySettings;
  providerGroups?: string[];
  accountGroups?: string[];
  thirdPartyAppWrite?: ThirdPartyAppWriteSettings;
  claudeCodeWriteTarget?: ClaudeCodeWriteTarget;
}

export interface CodexHomeEntry {
  id: string;
  path: string;
  enabled: boolean;
}

export interface CodexHomePreset {
  id: string;
  name: string;
  path: string;
}

export type ClaudeCodeWriteTarget = "all" | "codex" | "claudeCode";

export type ThirdPartyAppId =
  | "claudeCode"
  | "openCode"
  | "openClaw"
  | "hermesAgent"
  | "trae"
  | "workBuddy"
  | "zCode"
  | "deepSeekHarness"
  | "openViking";

export interface ThirdPartyAppWriteSettings {
  enabled: boolean;
  writeCodex: boolean;
  apps: Record<ThirdPartyAppId, boolean>;
  claudeSubagentModel: ClaudeSubagentModel;
}

/** Model identifier used for Claude Code background agents. */
export type ClaudeSubagentModel = string;

export interface NetworkProxySettings {
  enabled: boolean;
  proxyUrl: string;
  proxyPort: number | null;
}

export interface LoginStart {
  url: string;
  embedded: boolean;
}

export interface LoginStatus {
  ok: boolean;
  message: string;
  accountId?: string | null;
}

export interface CloudAuthState {
  enabled: boolean;
  baseUrl?: string | null;
  authenticated: boolean;
  userEmail?: string | null;
  userId?: string | null;
  lastSyncAt?: string | null;
  sessionExpired: boolean;
}

export interface SavedCloudLogin {
  email: string;
  password: string;
}

export interface CloudAuthenticationResult {
  state: CloudAuthState;
  passwordSaved: boolean;
  credentialStorageUpdated: boolean;
  syncWarning?: "aggregateSyncUnavailable";
}

export interface CloudSyncResult {
  uploaded: number;
  downloaded: number;
}

export interface CloudAnnouncement {
  /** Legacy Chinese content returned for compatibility with older clients. */
  content: string;
  contentZh: string;
  contentEn: string;
  link: string;
  enabled: boolean;
  textColor: string;
  backgroundColor: string;
  /** Older servers omit dark colors; desktop uses a readable dark palette in that case. */
  darkTextColor?: string | null;
  darkBackgroundColor?: string | null;
  scrollDurationSeconds: number;
  updatedAt?: string | null;
}

export interface CloudCurrencyRate {
  code: string;
  name: string;
  rate: number;
}

export interface CloudCurrencyRates {
  currencies: CloudCurrencyRate[];
  updatedAt: string | null;
}

export interface CloudNotification {
  id: string;
  titleZh: string;
  titleEn: string;
  contentZh: string;
  contentEn: string;
  link: string;
  linkLabelZh: string;
  linkLabelEn: string;
  enabled: boolean;
  publishedAt: string;
  updatedAt: string;
}

export interface CloudFaq {
  id: string;
  questionZh: string;
  questionEn: string;
  answerZh: string;
  answerEn: string;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface SkillMarketItem {
  id: string;
  title: string;
  description: string;
  version: string;
  archiveSize: number;
  archiveSha256: string;
  hasPreview: boolean;
  uploaderId?: string | null;
  official: boolean;
  installCount: number;
  createdAt: string;
  updatedAt: string;
  installed: boolean;
  installedVersion?: string | null;
  enabled: boolean;
}

export interface OfficialPluginItem {
  id: string;
  name: string;
  title: string;
  description: string;
  version: string;
  category: string;
  developer: string;
  brandColor?: string | null;
  iconUrl?: string | null;
  installed: boolean;
  enabled: boolean;
}

export type PromptPluginType = "injection" | "filter";

export interface PromptPluginItem {
  id: string;
  name: string;
  version: string;
  type: PromptPluginType;
  text: string;
  uploaderId?: string | null;
  installCount: number;
  createdAt: string;
  updatedAt: string;
  installed: boolean;
  installedVersion?: string | null;
  enabled: boolean;
}

export interface PromptPluginPublishInput {
  pluginId?: string | null;
  name: string;
  version: string;
  type: PromptPluginType;
  text: string;
}

export type SkillPackageKind = "archive" | "folder";

export interface SkillPackageSelection {
  path: string;
  kind: SkillPackageKind;
  name: string;
}

export interface SkillPublishInput {
  skillId?: string | null;
  title: string;
  description: string;
  version: string;
  package: SkillPackageSelection;
  preview?: FeedbackImageInput | null;
}

export interface FeedbackImageInput {
  fileName: string;
  mimeType: string;
  dataBase64: string;
}

export interface AccountArchiveImportResult {
  aggregatesImported?: number;
  imported: number;
  accountIds: string[];
  activeAccountId?: string | null;
  providersImported: number;
  providerIds: string[];
  activeProviderId?: string | null;
}

export type BubbleResetDisplay = "countdown" | "resetAt";
export type BubbleStyle = "classic" | "glass";

export interface DreamSkinThemeSummary {
  id: string;
  name: string;
}

export interface DeletedCloudAccount {
  id: string;
  email: string;
  note: string;
  expiresAt: string;
  plan: string;
  deletedAt: string;
}

export interface DeletedCloudProvider {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  deletedAt: string;
}

export interface DreamSkinMarketTheme {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  license: string;
  sourceUrl: string;
  tags: string[];
  theme: string;
  image: string;
  preview: string;
  themeSha256: string;
  imageSha256: string;
  previewUrl: string;
  installed: boolean;
  installedVersion?: string | null;
  updateAvailable: boolean;
}

export interface DreamSkinMarketResult {
  schemaVersion: number;
  updatedAt: string;
  repositoryUrl: string;
  cached: boolean;
  warning?: string | null;
  themes: DreamSkinMarketTheme[];
}

export interface DreamSkinCommunityTheme {
  applyCompatible: boolean;
  authorDisplayName: string;
  authorUserId: string;
  displayMeta: Record<string, unknown>;
  downloadCount: number;
  id: string;
  license: string;
  name: string;
  packageBytes: number;
  packageSha256: string;
  reviewedAt: string;
  slug: string;
  submittedAt: string;
  themeId: string;
  version: string;
  previewUrl: string;
  installed: boolean;
  installedVersion?: string | null;
  updateAvailable: boolean;
}

export interface DreamSkinCommunityPage {
  items: DreamSkinCommunityTheme[];
  total: number;
  offset: number;
  limit: number;
  cached: boolean;
  warning?: string | null;
}

export type DreamSkinResourcesPhase = "idle" | "checking" | "downloading" | "ready" | "error" | "unsupported";

export interface DreamSkinResourcesStatus {
  phase: DreamSkinResourcesPhase;
  installed: boolean;
  installedVersion?: string | null;
  availableVersion?: string | null;
  downloadedBytes: number;
  totalBytes?: number | null;
  error?: string | null;
}

export type DreamSkinSession = "unsupported" | "notInstalled" | "ready" | "active" | "paused";
export type DreamSkinAppearance = "auto" | "light" | "dark";

export interface DreamSkinStatus {
  supported: boolean;
  available?: boolean;
  restartRequired?: boolean;
  platform: string;
  installed: boolean;
  runtimeInstalled: boolean;
  session: DreamSkinSession;
  activeThemeId?: string | null;
  activeThemeName?: string | null;
  activeThemeAppearance?: DreamSkinAppearance | null;
  activeThemeOverlayOpacity?: number | null;
  enginePath?: string | null;
  savedThemes: DreamSkinThemeSummary[];
}

export interface DreamSkinImportOptions {
  name: string;
  appearance: DreamSkinAppearance;
  safeArea: "auto" | "left" | "right" | "center" | "none";
  taskMode: "auto" | "ambient" | "banner" | "off";
  focusX?: number | null;
  focusY?: number | null;
}
