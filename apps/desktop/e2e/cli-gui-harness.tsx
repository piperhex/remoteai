import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, ConfigProvider, theme } from 'antd';
import { CodexGuiPage } from '../src/pages/CodexGuiPage';
import { ProxyAccountPicker } from '../src/pages/codexGui/ProxyAccountPicker';
import { managedBackup, managedImages, managedSettings } from './antigravity-settings-fixture';
import { accountThreads, poolAccounts, poolProviders, poolSettings, poolSnapshot, poolUsage } from './concurrent-accounts-fixture';
import { RemoteGuiSettingsDialog } from '../src/pages/codexGui/remote/RemoteGuiSettingsDialog';
import { ConnectedChat } from '../../../shared/remote-chat/views/ConnectedChat';
import { RemoteGuiSidebar } from '../src/pages/codexGui/remote/RemoteGuiSidebar';
import { RemoteFileEnvironment } from '../src/pages/codexGui/remote/RemoteFileEnvironment';
import { RemoteUserMessage } from '../src/pages/codexGui/remote/RemoteUserMessage';
import { explorerRequest } from './project-explorer-fixture';
import type { CliRequest } from '../../../shared/cli-gui/types';
import { ChatController } from '../../../shared/remote-chat/client/controller';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { saveGlobalFontSize } from '../../../shared/appearance/fontSize';
import { setInterfaceLanguage } from '../../../shared/localization/interfaceLanguage';
import { translate, type Translate } from '../src/i18n';
import { mainSideChatThread, sideChatFixture, sideChatModels, sideToolDetails } from './workspace-side-chat-fixture';
import type { SideChatRequest } from '../../../shared/conversation/sideChat/protocol';
import { createCliGuiFixture, sidebarCodexThread, cliGitStatus } from './cli-gui-fixture';
import { demoTaskReview } from './demo-task-review';
import { RemoteAccountPicker } from '../../../shared/conversation/remote/RemoteAccountPicker';
import { saveProject } from '../../../shared/conversation/projectCatalog';
import { applyThemeMode } from '../src/utils/themeMode';
import { setThemeMode } from '../../web/src/theme/preference';
import styles from '../../../shared/conversation/styles.module.less';
import { RemoteGuiTools } from '../../../shared/conversation/remote/RemoteGuiTools';
import { RemoteGuiProject } from '../../../shared/conversation/remote/RemoteGuiProject';
import { useRemoteCliInstaller } from '../../../shared/conversation/remote/useRemoteCliInstaller';
import { getGuiController, retainGuiSession } from '../src/pages/codexGui/session';
import { guiComposer } from '../src/pages/codexGui/composerBridge';
import { guiToolRequest } from '../src/remoteChat/guiTools';
import { isDesktopApp } from '../src/api/backend';
import { readDroppedFiles, subscribeFileDrop } from '../src/pages/codexGui/fileDrop';
import { readClipboardImages } from '../src/pages/codexGui/clipboardImages';
import { runningFixtureMetrics, runningFixtureThreads, runningFixtureSidebar } from './running-conversations-fixture';
import type { GuiEvent } from '../../../shared/conversation/types';
import { SIDEBAR_EVENT } from '../../../shared/remote-chat/sidebar';
import { historyDelta } from '../../../shared/remote-chat/historySync';
import { basicChatHandshake } from '../../../shared/remote-chat/testing/handshake';
import { demoHistoryDelta, type DemoHistoryRequest } from './demo-history';
import { saveGuiSkin } from '../src/pages/codexGui/guiSkin';
import { useDreamSkin } from '../src/pages/codexGui/useDreamSkin';
import { DashboardNavigation, type DashboardPage } from '../src/components/dashboard/DashboardNavigation';
import { useDesktopLayout } from '../../../shared/layout/useDesktopLayout';
import { ChatTools as WebChatTools } from '../../web/src/chat/ChatTools';
import { PrimaryPagePager } from '../../web/src/navigation/PrimaryPagePager';
import type { PrimaryPage } from '../../../shared/navigation/pageSwipe';
import 'antd/dist/reset.css';
import '../src/pages/codexGui/remote/remoteGui.less';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'local';
const nativeFileDrop = mode === 'remote' && isDesktopApp
  ? { subscribe: subscribeFileDrop, readFiles: readDroppedFiles } : undefined;
const dark = params.has('dark');
if (params.has('skin')) saveGuiSkin({ mode: 'custom', themeId: 'layout-fixture', overlayOpacity: 0.35 });
await (mode === 'web' ? import('../../web/src/styles.css') : import('../src/styles.css'));
if (mode === 'web') await import('../../web/src/chat/desktopScrollbars.less');
(mode === 'web' ? setThemeMode : applyThemeMode)(dark ? 'dark' : 'light');
setInterfaceLanguage('zh');
saveGlobalFontSize(params.has('maximum') ? 24 : params.has('large') ? 20 : 14);
const fixture = createCliGuiFixture(!params.has('missing'), { manualInstall: params.has('progress') });
if (params.has('antigravitySlider')) {
  const { sample, sampleProvider } = await import('../../../shared/accounts/testing/antigravityAccount');
  const provider = sampleProvider(sample);
  fixture.accounts.read = async () => ({ running: true, selection: { kind: 'provider', id: provider.id },
    choices: [{ kind: 'provider', id: provider.id, name: provider.name, detail: provider.model, available: true }] });
}
const scopedComposer = mode !== 'local' && params.has('inheritedAccess');
if (scopedComposer) {
  const release = retainGuiSession();
  window.addEventListener('pagehide', release, { once: true });
  await getGuiController().connect();
}
const concurrent = params.has('concurrent');
if (params.has('sideChat')) fixture.codexThreads.splice(0, fixture.codexThreads.length, mainSideChatThread);
const managedFallback = params.has('managedFallback');
const settingsProviders = managedFallback ? [...poolProviders, managedBackup] : poolProviders;
let accountSettings = managedFallback ? managedSettings : poolSettings;
if (concurrent) {
  fixture.accounts.read = poolSnapshot;
  fixture.codexThreads.splice(0, fixture.codexThreads.length, ...accountThreads);
}
const modelRequests: unknown[] = [];
const contextCapacities = new Map<string, number | null>();
const runningThreads = params.has('running')
  ? runningFixtureThreads().slice(0, params.has('agents') ? 2 : undefined) : null;
let runningEvent: (event: GuiEvent) => void = () => {};
saveProject({ path: 'F:/projects/remoteai', name: 'Remote AI' });
const controller = new ChatController(events => ({ start() {
  if (params.has('sideChat')) sideChatFixture.subscribe(events.event);
  if (params.has('deliveryNotice')) Object.assign(window, { reportDeliveryIssue: (error: string) => {
    const threadId = controller.snapshot().selected?.id;
    if (!threadId) throw new Error('Select a conversation before reporting a delivery issue');
    events.delivery?.({ threadId, requestId: 'test-send', phase: 'unknown' });
    events.error(error);
  } });
  Object.assign(window, { reconnectGui: () => {
    events.mode('offline');
    requestAnimationFrame(() => { events.mode('relay'); events.ready(); });
  } });
  runningEvent = events.event; events.mode('direct'); events.ready();
}, stop() {},
  request: async <T,>(method: string, value?: unknown): Promise<T> => {
    const body = value as (DemoHistoryRequest & { threadId?: string; archived?: boolean }) | undefined;
    if (params.has('sideChat') && method === 'connect') {
      return { ...basicChatHandshake, sideChatV1: true, sideChatInputsV1: !params.has('legacySide'),
        sideChatAccessV1: !params.has('legacySide') && !params.has('legacyAccess') } as T;
    }
    if (params.has('sideChat') && body?.operation === 'dictation') {
      const request = value as { action: string; data?: string };
      if (request.action === 'prepare') return { sessionId: 'test-side-voice' } as T;
      if (request.action === 'transcribe' && request.data) return { text: '  帮我看看这个改动。  ' } as T;
      if (request.action !== 'cancel') throw new Error('Expected recorded audio');
      return {} as T;
    }
    if (body?.operation === 'cliGui') return fixture.transport.request<T>((body as { request: CliRequest }).request);
    if (body?.operation === 'sideChat') return sideChatFixture.request<T>(body as SideChatRequest);
    if (params.has('sideChat') && body?.operation === 'toolDetails') {
      return sideToolDetails(value as Parameters<typeof sideToolDetails>[0]) as T;
    }
    if (body?.operation === 'guiProjects') return [{ cwd: 'F:/projects/remoteai', label: 'Remote AI' }] as T;
    if (body && ['projectDirectories', 'projectEntryAction', 'guiProjectSelect'].includes(body.operation ?? '')) {
      return explorerRequest<T>(body);
    }
    if (method === 'connect') return { ...basicChatHandshake,
      ...(!params.has('legacyPlan') && { planModeV1: true }),
      ...(params.has('agents') && { runningAgentsV1: true, guiToolWatchV1: true }),
    } as T;
    if (params.has('cliVersions') && body?.operation?.startsWith('guiCli')) {
      return await guiToolRequest({ ...body }) as T;
    }
    if (params.has('agents') && ['runningAgents', 'guiToolWatch', 'guiToolUnwatch'].includes(body?.operation ?? '')) {
      return fetch('/__running_agents__', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
    }
    if (params.has('historyFixture') && ['list', 'read', 'resume', 'syncHistory'].includes(body?.operation ?? '')) {
      const data = await fetch('/__thread_history__', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
      if (body?.operation === 'syncHistory' && data.fullHistory) {
        const { boundedHistoryDelta } = await import('../../../shared/remote-chat/testing/history');
        return boundedHistoryDelta(data.thread, body.known, body.window) as T;
      }
      return body?.operation === 'syncHistory' ? { ...historyDelta(data.thread, body.known), page: data.page } as T : data;
    }
    if (body?.operation === 'contextSettingsRead' || body?.operation === 'contextSettingsWrite') {
      const thread = (runningThreads ?? fixture.codexThreads).find(item => item.id === body.threadId);
      if (!thread) throw new Error('Unknown Codex thread');
      if (body.operation === 'contextSettingsWrite') {
        const { settings } = body as { settings: { capacity: number | null } };
        contextCapacities.set(thread.id, settings.capacity);
        return { ...settings, update: 'nextTurn' } as T;
      }
      const capacity = contextCapacities.has(thread.id) ? contextCapacities.get(thread.id)
        : thread.id === sidebarCodexThread.id ? 64000 : 128000;
      return { capacity, appliesNextTurn: true } as T;
    }
    if (concurrent && body?.operation === 'usageSummary') return poolUsage(body.threadId, accountSettings) as T;
    if (body?.operation === 'usageSummary') return { totalTokens: 125000, estimatedCostUsd: 4.5,
      primaryRemainingPercent: 80, primaryRemainingAggregated: false, providerEstimatedCost: null } as T;
    if (runningThreads && body?.operation === 'conversationMetrics') return runningFixtureMetrics(body.threadId) as T;
    if (params.has('changeReview') && body?.operation === 'guiTaskReview') return demoTaskReview(body) as T;
    if (params.has('changeReview') && (body?.operation?.startsWith('guiGit') ||
      ['list', 'read', 'resume', 'syncHistory', 'savedTurnReview'].includes(body?.operation ?? ''))) {
      const data = await fetch('/__review_fixture__', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
      return body?.operation === 'syncHistory' ? demoHistoryDelta(data.thread, body) as T : data as T;
    }
    if (body?.operation === 'guiGitChanges') return { root: 'F:/projects/remoteai', branch: 'main',
      head: null, files: [] } as T;
    if (body?.operation === 'queueRead' || (!runningThreads && body?.operation === 'queueEnqueue')) {
      // This host completes each turn immediately, so follow-ups drain the queue on arrival.
      if (body.operation === 'queueEnqueue') fixture.codex({ ...body, operation: 'send' });
      return { revision: fixture.codexPrompts.length, threads: {} } as T;
    }
    if (body?.operation === 'list') return {
      data: runningThreads ? (body.archived ? [] : runningThreads.slice(0, 3)) : fixture.codexThreads,
      sidebar: runningThreads ? runningFixtureSidebar(runningThreads) : undefined, nextCursor: null } as T;
    if (body && !runningThreads
      && ['read', 'resume', 'start', 'send', 'goalGet', 'goalSet', 'goalClear'].includes(body.operation ?? '')) {
      return fixture.codex(body) as T;
    }
    if (body?.operation === 'read' || body?.operation === 'resume') return {
      thread: runningThreads?.find(thread => thread.id === body.threadId) ?? sidebarCodexThread } as T;
    if (body?.operation === 'syncHistory') return demoHistoryDelta(
      runningThreads?.find(thread => thread.id === body.threadId)
        ?? fixture.codexThreads.find(thread => thread.id === body.threadId) ?? sidebarCodexThread, body) as T;
    if (body?.operation === 'models' || body?.operation === 'modelsRefresh') {
      modelRequests.push(body);
      if (scopedComposer) {
        const composer = await guiComposer.read(body.threadId ?? null);
        return { data: composer.models, composer } as T;
      }
      const models = fixture.models();
      return { data: params.has('sideChat') ? sideChatModels(models, params.has('sideCatalog')) : models } as T;
    }
    if (scopedComposer && body?.operation === 'composerSet') {
      return await guiComposer.update((body as { settings?: unknown }).settings, body.threadId ?? null) as T;
    }
    return { data: [], nextCursor: null } as T;
  },
}));
controller.pagedTurnReviews = true;
controller.deferProcessDetails = params.has('deferProcesses');
fixture.transport.subscribe(change => runningEvent({ method: 'cliGui/changed', params: change ?? {} }));
fixture.transport.subscribeAccountChange?.(() => runningEvent({ method: 'guiAccounts/selectionChanged', params: {} }));
Object.assign(controller.guiAccounts, fixture.accounts);
if (concurrent) {
  controller.guiTools.settings.accounts = async () => ({ accounts: poolAccounts, providers: settingsProviders });
  if (managedFallback) controller.guiTools.settings.images = managedImages();
  controller.guiTools.settings.autoSwitch = {
    read: async () => accountSettings, write: async settings => (accountSettings = settings),
  };
}
if (!params.has('cliVersions')) controller.guiTools.status = async () => ({
  version: '0.150.0', installing: params.has('codex-progress'),
  release: params.has('codex-progress') ? { version: '0.151.0', size: 32 * 1024 * 1024 } : undefined,
  progress: params.has('codex-progress')
    ? { downloaded: 8 * 1024 * 1024, total: 32 * 1024 * 1024, phase: 'downloading' } : null, error: '' });
controller.guiTools.workspace = async request => cliGitStatus(request.cwd);
fixture.accounts.subscribe(() => { void controller.refreshModels(); });
const device = { deviceId: 'pc', name: 'Office PC', platform: 'Windows', online: true };
const t: Translate = (key, values) => translate('zh', key, values);

function RemoteFiles({ children, ready, threadId }: { children: ReactNode; ready: boolean; threadId?: string }) {
  if (mode !== 'remote') return children;
  return <RemoteFileEnvironment controller={controller} ready={ready} threadId={threadId ?? null}
    deviceId={device.deviceId}>{children}</RemoteFileEnvironment>;
}

function Harness({ active: foreground = true }: { active?: boolean }) {
  const [page, setPage] = useState<DashboardPage>('codexGui');
  const active = foreground && page === 'codexGui';
  const desktop = useDesktopLayout();
  const skinStyle = useDreamSkin(mode === 'remote');
  useEffect(() => {
    if (mode === 'local' && params.has('native')) void getGuiController().connect();
  }, []);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const installer = useRemoteCliInstaller(controller.guiTools, mode !== 'local');
  const algorithm = dark ? theme.darkAlgorithm : theme.defaultAlgorithm;
  const accounts = concurrent && mode === 'local'
    ? <ProxyAccountPicker active accounts={poolAccounts} providers={settingsProviders} aggregateApis={[]}
      privacyMode={false} busy={false} loading={false} onSwitchAccount={async () => false}
      onSwitchProvider={async () => false} computers={{ current: null, devices: [device], allowLocal: true,
        authenticated: true, loading: false, error: '', refresh() {}, login() {}, choose() {} }} />
    : <RemoteAccountPicker client={fixture.accounts} ready active privacyMode={false}
    renderSettings={concurrent && mode === 'remote' ? onClose => <RemoteGuiSettingsDialog
      client={controller.guiTools.settings} privacyMode={false} onClose={onClose} /> : undefined}
    computers={{ current: mode === 'local' ? null : device, devices: [device], allowLocal: true,
      authenticated: true, loading: false, error: '', refresh() {}, login() {}, choose() {} }} />;
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: mode === 'web' ? algorithm
    : [algorithm, theme.compactAlgorithm], token: { colorPrimary: '#28837f',
      fontFamily: mode === 'web' ? "Inter, 'PingFang SC', 'Microsoft YaHei', sans-serif"
        : '"DM Sans", "Microsoft YaHei UI", sans-serif' } }}><App>
    {params.has('hub') && mode !== 'web' && <DashboardNavigation page={page} t={t} onPageChange={setPage} />}
    {page !== 'codexGui' && <input aria-label="Other page input" />}
    <main className={mode === 'remote' ? `${styles.page} chat-page gui-remote-workspace`
      : mode === 'web' ? 'chat-page' : ''} data-dream-skin={skinStyle ? 'true' : undefined}
      style={{ height: params.has('hub') && mode !== 'web' ? 'calc(100dvh - 48px)' : '100dvh',
        display: active ? undefined : 'none', ...skinStyle }}>
      {mode === 'local' ? <CodexGuiPage active={active} accountPicker={accounts} providers={[]} aggregateApis={[]}
        plugins={{ authenticated: false, onLogin() {}, notify() {}, t }} />
        : <RemoteFiles ready={state.ready} threadId={state.selected?.id}>
        <ConnectedChat chat={{ state, controller, foreground: true }} device={device} devices={[device]}
          active={active} scope={`cli-test-${mode}`} email="test@example.test" chooseDevice={() => {}}
          cliVersion={params.has('cliVersions') ? installer.version : '0.150.0'}
          accountPicker={concurrent && mode === 'web' ? undefined : accounts}
          scrollableComposer={mode === 'remote'}
          renderUserMessage={mode === 'remote' ? props => <RemoteUserMessage {...props}
            controller={controller} state={state} active={active} /> : undefined}
          nativeFileDrop={nativeFileDrop}
          readClipboardImages={nativeFileDrop && params.has('sideChat') ? readClipboardImages : undefined}
          headerActions={mode === 'web' && !desktop
            ? <WebChatTools client={controller.guiTools} active connected={state.ready}
              cwd={state.selected?.cwd ?? state.draftProject?.cwd ?? ''} deviceName={device.name} />
            : <RemoteGuiTools controller={controller} state={state} installer={installer} active />}
          composerHeader={(mode !== 'web' || desktop) && <RemoteGuiProject state={state} controller={controller} active computers={{
            current: device, devices: [device], allowLocal: false, authenticated: true,
            loading: false, error: '', refresh() {}, login() {}, choose() {},
          }} />}
          renderSidebar={mode === 'remote' ? actions => <RemoteGuiSidebar state={state} controller={controller}
            actions={actions} accountPicker={accounts}
            focusMode={{ focused: false, onToggleFocus() {} }} /> : undefined} />
        </RemoteFiles>}
    </main>
  </App></ConfigProvider></ApplicationTypography>;
}
function MobilePages() {
  const [page, setPage] = useState<PrimaryPage>('chat');
  return <div className="main-content" style={{ height: '100dvh', display: 'flex' }}>
    <PrimaryPagePager page={page} onChange={setPage} pages={{ chat: <Harness active={page === 'chat'} />,
      accounts: <button onClick={() => setPage('chat')}>Return to chat</button>,
      discover: <div>Discover</div>, settings: <div>Settings</div> }} />
  </div>;
}
if (mode !== 'local') controller.start();
else if (params.has('deliveryNotice')) Object.assign(window, { reportDeliveryIssue: getGuiController().report });
if (mode !== 'local') Object.assign(window, { emitRemoteGuiEvent: runningEvent });
if (params.has('historyFixture')) Object.assign(window, { historyPending: () => controller.snapshot().historyLoading });
Object.assign(window, { cliFixture: fixture, cliModelRequests: modelRequests, setCliLanguage: setInterfaceLanguage });
if (runningThreads) Object.assign(window, {
  setRunningLanguage: setInterfaceLanguage,
  archiveRunningConversations: () => mode === 'local'
    ? getGuiController().filter('', true) : controller.list({ archived: true }),
  runningConversationArchived: () => mode === 'local'
    ? getGuiController().getSnapshot().archived : controller.snapshot().selectedArchived,
  finishRunningConversations: (count: number) => {
  runningThreads.slice(0, count).forEach(thread => {
    thread.status = { type: 'idle' };
    thread.turns = thread.turns!.map(turn => ({ ...turn, status: 'completed' }));
    runningEvent({ method: 'turn/completed', params: { threadId: thread.id, turn: thread.turns[0] } });
  });
  runningEvent({ method: SIDEBAR_EVENT, params: runningFixtureSidebar(runningThreads, 2) });
} });
createRoot(document.getElementById('root')!).render(params.has('swipe') ? <MobilePages /> : <Harness />);
