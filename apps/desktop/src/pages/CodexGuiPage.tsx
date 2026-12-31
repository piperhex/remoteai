import { displayText } from '../../../../shared/localization/uiText';
import { TaskRecoveryPrompt } from '../../../../shared/conversation/recovery/TaskRecoveryPrompt';
import { localRecovery } from '../../../../shared/conversation/recovery/local';
import { CliGuiProvider, useCliGui } from '../../../../shared/cli-gui/context';
import { localCliTransport } from '../../../../shared/cli-gui/localTransport';
import { CliPermissions } from '../../../../shared/cli-gui/CliPermissions';
import { CliInstaller } from '../../../../shared/cli-gui/CliInstaller';
import { cliErrorText } from '../../../../shared/cli-gui/errors';
import { useLocalAgentHub } from './codexGui/useLocalAgentHub';
import { ImageLoaderContext } from '../../../../shared/conversation/useImageSource';
import { CliRuntimeTools } from '../../../../shared/cli-gui/CliRuntimeTools';
import { localGitClient } from './codexGui/localGitClient';
import { EngineSelector } from '../../../../shared/cli-gui/EngineSelector';
import { ImageAiContext } from '../../../../shared/chat/ImageAiContext';
import { DesktopUsageContext } from '../../../../shared/chat/DesktopUsageContext';
import { ToolDetailsContext } from '../../../../shared/chat/DeferredToolDetails';
import { useUsageStatus } from './codexGui/useUsageStatus';
import { prepareImageEdit } from '../../../../shared/remote-chat/views/prepareImageEdit';
import { uiText } from "../../../../shared/localization/uiText";
import { useGuiLanguage } from '../../../../shared/localization/useGuiLanguage';
import { formatRemoteError } from '../../../../shared/localization/errors';
import { GuiAccountMenuRef, GuiAccountNotice, useOpenGuiAccountMenu,
  visibleAccountError } from '../../../../shared/conversation/GuiAccountPrompt';
import { DiffTextContext } from "../../../../shared/chat/diffText";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useVisibleGuiState } from './codexGui/useVisibleGuiState';
import { LocalRunningConversations } from './codexGui/LocalRunningConversations';
import { Alert, Button } from "antd";
import { PanelToggleButton } from '../../../../shared/chat/PanelToggleButton';
import { PanelBottom, PanelLeftClose, PanelLeftOpen, RefreshCw } from "lucide-react";
import { canManageCodexConnection, hasLocalBackend, isDesktopApp } from "../api/backend";
import { getGuiController, retainGuiSession } from "./codexGui/session";
import { canEditMessage } from "../../../../shared/conversation/editMessage";
import { canForkConversation } from "./codexGui/forkConversation";
import { ThreadSidebar, threadTitle } from "./codexGui/ThreadSidebar";
import { Composer, type ComposerHandle } from "./codexGui/Composer";
import { ChatFileReferencesProvider } from '../../../../shared/chat/ChatFileReferences';
import { WebhookDraftContext } from '../../../../shared/webhooks/useWebhookDraft';
import { ImageAnnotationsProvider } from '../../../../shared/chat/ImageAnnotations';
import { Messages } from "./codexGui/Messages";
import { ConversationRetryProvider } from "./codexGui/ConversationRetryProvider";
import { Approvals } from "./codexGui/Approvals";
import { AsyncQuestions } from "./codexGui/AsyncQuestions";
import { CliVersionMenu, Installer } from "../../../../shared/conversation/Installer";
import { GuiSetupAlerts } from "./codexGui/GuiSetupAlerts";
import { useCliInstaller } from "./codexGui/useCliInstaller";
import { DetailsWorkspace } from "../../../../shared/conversation/DetailsWorkspace";
import { SideChatWorkspace } from '../../../../shared/conversation/sideChat/SideChatWorkspace';
import { PROJECT_PREFIX } from '../../../../shared/remote-chat/projectComputer';
import { dictationClient } from './codexGui/dictation/client';
import { readClipboardImages } from './codexGui/clipboardImages';
import { readDroppedFiles, subscribeFileDrop } from './codexGui/fileDrop';
import { guiApi } from '../../../../shared/conversation/api';
import { ConversationChangesButton } from "../../../../shared/conversation/ConversationChangesButton";
import { useGuiLayout } from "./codexGui/useGuiLayout";
import { useConversationReadState } from "./codexGui/useConversationReadState";
import { useTitleSettings } from "./codexGui/useTitleSettings";
import styles from "../../../../shared/conversation/styles.module.less";
import { WorkspaceOperationContext } from "./codexGui/workspaceOperationContext";
import type { AggregateApi, Provider } from "../types";
import { useDreamSkin } from "./codexGui/useDreamSkin";
import { FocusModeButton, type GuiFocusMode } from "../../../../shared/conversation/FocusModeButton";
import { useRemoteTerminalLauncher } from "../../../../shared/remote-chat/useRemoteTerminalLauncher";
import { projectTerminals } from "./codexGui/terminal/projectTerminals";
import { nativeSshDrop } from "../../../../shared/terminal/views/sshDrop";
import { TerminalWorkspaceProvider } from '../../../../shared/terminal/TerminalWorkspaceProvider';
import { MobileConnectionStatus } from "./codexGui/MobileConnectionStatus";
import { AssistanceButton } from '../remoteAssistance/AssistanceButton';
import { GUI_VIEW_TITLES, type GuiView } from "./codexGui/GuiNavigation";
import type { SkillsMarketPageProps } from "./skillsMarket/types";
import type { SyncComputerDirectory } from './codexGui/syncHosts';
import paneStyles from "./codexGui/workspacePanes.module.less";
import { useOpenNotifiedThread, type ThreadNavigation } from "./codexGui/useNotificationNavigation";

const GuiPluginsPage = lazy(() => import("./codexGui/GuiPluginsPage"));
const GuiMigrationPage = lazy(() => import("./codexGui/GuiMigrationPage"));
const ScheduledTasksPage = lazy(() => import("./codexGui/scheduledTasks/ScheduledTasksPage")
  .then((module) => ({ default: module.ScheduledTasksPage })));
const TerminalPanel = lazy(() => import("../../../../shared/terminal/views/TerminalPanel"));

type CodexGuiPageProps = {
  phone?: import('../../../../shared/remote-chat/devices').ChatComputer;
  acceptBrowserAnnotation?: boolean;
  acceptReference?: boolean;
  active: boolean; accountPicker: ReactNode; providers: Provider[]; aggregateApis: AggregateApi[];
  windowControls?: ReactNode; plugins: Omit<SkillsMarketPageProps, "active">;
  hostPicker?: ReactNode; accountRequired?: boolean;
  focusMode?: GuiFocusMode;
  notificationTarget?: ThreadNavigation;
  syncComputers?: SyncComputerDirectory;
};

export function CodexGuiPage(props: CodexGuiPageProps) {
  const { active } = props;
  const focusMode = useGuiLayout(active, !props.focusMode);
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  if (!visited) return null;
  if (!hasLocalBackend) return <div className={styles.install}><h2>Codex GUI</h2><p>{uiText("client.composer.openTheWebAddressProvidedByRemoteAiToStart")}</p></div>;
  return <CliGuiProvider transport={localCliTransport} enabled={active} phone={props.phone}>
    <Workspace {...props} {...(props.focusMode ?? focusMode)} />
  </CliGuiProvider>;
}

function Workspace({ active, acceptBrowserAnnotation, acceptReference, accountPicker, windowControls, plugins,
  hostPicker, notificationTarget, syncComputers,
  focused, onToggleFocus, accountRequired: missingAccount = false }: CodexGuiPageProps & GuiFocusMode) {
  const language = useGuiLanguage();
  const cli = useCliGui()!;
  const diffText = useCallback((source: string, values?: Record<string, string | number>) =>
    displayText(source, values, language), [language]);
  const skinStyle = useDreamSkin(active);
  const [controller] = useState(getGuiController);
  const [view, setView] = useState<GuiView>("conversation");
  const observeDraft = acceptBrowserAnnotation || acceptReference;
  const { state, visible } = useVisibleGuiState(controller, active, observeDraft);
  const hub = useLocalAgentHub(state, controller);
  const external = hub.external && view === "conversation";
  const conversationActive = visible && view === "conversation";
  const { usage, concurrent, refresh } = useUsageStatus(visible, hub.external ? undefined : hub.codexId);
  const accountRequired = missingAccount && !concurrent;
  useConversationReadState(conversationActive && !!hub.codexId, controller);
  const openTaskConversation = (threadId: string) => {
    cli?.controller.showCodex();
    setView("conversation");
    controller.filter("", false);
    void controller.select(threadId);
  };
  const composer = useRef<ComposerHandle>(null);
  useOpenNotifiedThread({ target: notificationTarget, controller,
    ready: active && state.connection === "ready"
      && (!notificationTarget?.draft || (!state.sending && !cli.state.busy && !state.phone)),
    newDraft: cwd => {
      cli.controller.newConversation(cwd);
      controller.newConversation();
      controller.setProject(cwd);
    },
    showConversation: () => { cli?.controller.showCodex(); setView("conversation"); } });
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 900);
  const accounts = useOpenGuiAccountMenu(() => setCollapsed(false));
  const error = visibleAccountError(state.error, accountRequired);
  const installer = useCliInstaller(active, controller, true);
  useEffect(retainGuiSession, [controller]);
  useTitleSettings(active, controller.titles.settings);
  useEffect(() => {
    if (isDesktopApp || !installer.version) return;
    if (active || observeDraft) void controller.connect();
    else controller.suspend();
  }, [active, observeDraft, controller, installer.version]);
  const { visible: current, project, cwd: workspaceProject } = hub;
  const thread = hub.thread;
  const { codexActions } = hub;
  const usedComposer = useRef(false);
  useEffect(() => {
    if (hub.external || installer.version) usedComposer.current = true;
  }, [hub.external, installer.version]);
  const missingCodex = !hub.external && !installer.version;
  const workspaceActive = visible && view === 'conversation';
  const baseUrl = syncComputers?.identity?.baseUrl;
  const userId = syncComputers?.identity?.userId;
  const { client, api: terminalApi } = useMemo(() =>
    projectTerminals(baseUrl && userId ? { baseUrl, userId } : null), [baseUrl, userId]);
  const terminal = useRemoteTerminalLauncher({ client, cwd: workspaceProject, connected: workspaceActive });
  const pending = state.approvals.filter((event) => event.params.threadId === state.selected);
  const navigationApproval = state.approvals.find((event) =>
    view !== "conversation" || event.params.threadId !== state.selected);
  const running = state.sending || Object.values(state.conversations).some((value) => value.activeTurn);
  const canQuote = hub.view.connection === "ready" && !hub.view.sending && !hub.view.archived
    && state.compacting !== state.selected;
  return <ImageLoaderContext.Provider value={hub.image}>
    <ToolDetailsContext.Provider value={{ load: hub.toolDetails,
      active: conversationActive && hub.view.connection === 'ready' }}>
    <DesktopUsageContext.Provider value={{ usage, visible, refresh, concurrent: hub.external ? undefined : concurrent }}>
    <ImageAiContext.Provider value={{ enabled: conversationActive && canQuote && !state.workspaceBusy,
    send: async (text, source) => {
      const image = await prepareImageEdit(source);
      if (controller.getSnapshot().selected !== state.selected) return false;
      if (!state.selected && controller.getSnapshot().settings.cwd !== state.settings.cwd) return false;
      return hub.send({ text, images: [image], access: state.settings.access });
    } }}><DiffTextContext.Provider value={diffText}><WorkspaceOperationContext.Provider value={{ busy: Boolean(state.workspaceBusy),
    setBusy: controller.setWorkspaceBusy }}>
    <TerminalWorkspaceProvider panel={hasLocalBackend ? terminal : undefined}>
    <ImageAnnotationsProvider shareWithParent={acceptBrowserAnnotation}>
    <DetailsWorkspace readSavedReview={localGitClient.savedReview} active={workspaceActive}
      selected={hub.id}>
    {!hub.external && !hub.state.origin && !state.archived && <SideChatWorkspace
      client={guiApi} parentId={hub.codexId} connected={state.connection === 'ready'} models={state.models}
      accessSupported={!workspaceProject.startsWith(PROJECT_PREFIX)} dictation={dictationClient}
      refreshModels={() => controller.refreshModels().catch(controller.report)}
      readClipboardImages={isDesktopApp ? readClipboardImages : undefined}
      nativeFileDrop={isDesktopApp ? { subscribe: subscribeFileDrop, readFiles: readDroppedFiles } : undefined}
      cwd={state.selected ? state.projectOverrides[state.selected] : undefined} settings={state.settings} />}
    <WebhookDraftContext.Provider value={notificationTarget?.draft}>
    <ChatFileReferencesProvider>
    <div className={`${styles.page} ${collapsed ? styles.collapsed : ""}`}
      data-dream-skin={skinStyle ? "true" : undefined} style={skinStyle}>
    {!collapsed && <ThreadSidebar state={cli.state.origin ? { ...state, selected: null } : state}
      controller={controller} accountPicker={<GuiAccountMenuRef.Provider value={accounts.menu}>
        {accountPicker}</GuiAccountMenuRef.Provider>}
      focused={focused} onToggleFocus={onToggleFocus} view={view} onNavigate={setView}
      scheduledTasksAvailable={canManageCodexConnection} />}
    <div className={styles.workspace}>
      <TaskRecoveryPrompt client={localRecovery} enabled={active && state.connection === 'ready'}
        openThread={openTaskConversation} />
      <header className={`${styles.header} workspace-toolbar`} data-running-conversations-host
        data-tauri-drag-region={isDesktopApp || undefined}>
        <Button type="text" icon={collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          aria-label={collapsed ? uiText("client.composer.expandConversationList") : uiText("client.composer.collapseConversationList")} onClick={() => setCollapsed(!collapsed)} />
        {collapsed && <FocusModeButton focused={focused} onToggleFocus={onToggleFocus} />}
        <div className={styles.heading} data-tauri-drag-region={isDesktopApp || undefined}>
          <strong data-tauri-drag-region={isDesktopApp || undefined}>
            {view === "conversation" && thread ? threadTitle(thread) : GUI_VIEW_TITLES[view]}
          </strong>
        </div>
        <div className={styles.headerActions} data-tauri-drag-region={isDesktopApp || undefined}>
          {isDesktopApp && <AssistanceButton />}
          {isDesktopApp && <MobileConnectionStatus />}
          {external ? <CliRuntimeTools refreshModels={controller.refreshModels} /> : <>{installer.version && <Button type="text" icon={<RefreshCw size={16} />} aria-label={uiText("client.composer.reconnectCodex")}
            disabled={Boolean(running)} loading={state.connection === "connecting"}
            onClick={() => void controller.connect()} />}
          <CliVersionMenu installer={installer} running={Boolean(running)} /></>}
          {hasLocalBackend && view === "conversation" && <PanelToggleButton icon={<PanelBottom size={16} />}
            label={terminal.open ? uiText("client.chat.hideTerminal") : uiText("client.composer.openTerminal")}
            expanded={terminal.open} active={terminal.tabs.length > 0} onClick={terminal.toggle} />}
          {view === "conversation" && <ConversationChangesButton value={current} git={localGitClient}
            cwd={workspaceProject} threadId={thread?.id} />}
        </div>
        {focused && windowControls && <div className={styles.focusWindowControls}>{windowControls}</div>}
        <LocalRunningConversations state={state} visible={visible} onSelect={openTaskConversation}
          onOpen={() => setView('conversation')} />
      </header>
      <div className="cli-gui-codex-content" data-engine={hub.engine}>
      {accountRequired && view === 'conversation' && installer.version && <GuiAccountNotice className={styles.error} />}
      {(cli.state.error || error) && <div className={view === 'conversation' ? styles.conversationErrors : undefined}>
        {cli.state.error && <Alert className={styles.error} message={cliErrorText(cli.state.error)}
          type="error" closable onClose={() => cli.controller.patch({ error: '' })} />}
        {error && <Alert className={styles.error} message={formatRemoteError(language, error)}
          type="error" closable onClose={controller.clearError} />}
      </div>}
      <GuiSetupAlerts computerUseSetup={state.computerUseSetup} computerUseProgress={state.computerUseProgress}
        unattendedSetup={state.unattendedSetup} />
      {navigationApproval && <button className={styles.pendingBanner} onClick={() => {
        openTaskConversation(navigationApproval.params.threadId!);
      }}>{uiText("client.composer.aConversationNeedsYourApprovalClickToReview")}</button>}
      {view !== "conversation" && <div className={paneStyles.feature}>
        <Suspense fallback={<div className={paneStyles.loading} role="status">{uiText("client.projectBrowser.loading")}</div>}>
          {view === "scheduled-tasks" && <ScheduledTasksPage active={active} cwd={project}
            onOpenThread={openTaskConversation} />}
          {view === "plugins" && <GuiPluginsPage {...plugins} active={active} />}
          {view === "conversation-migration" && <GuiMigrationPage active={active} notify={plugins.notify}
            computers={syncComputers} />}
        </Suspense>
      </div>}
      <div className={paneStyles.conversation} hidden={view !== "conversation"}>
      {missingCodex && !usedComposer.current ? <><Installer installer={installer} />
        <footer className="cli-gui-footer"><EngineSelector active={false} /></footer></> :
        <ConversationRetryProvider controller={controller} state={state}>
        <Messages value={current} selected={hub.id} active={conversationActive}
          welcome={missingCodex ? <Installer installer={installer} />
            : !hub.installed
              ? <div className="cli-gui-install-region"><CliInstaller /></div> : undefined}
          positions={controller.readingPositions} canUndoChanges={codexActions && !hub.attached}
          onShowLatest={hub.attached ? cli.controller.showLatest : undefined}
          onLoadNewer={cli.state.olderView && cli.controller.loadNewer}
          onLoadOlder={hub.attached ? async () => { await hub.loadOlder(); return undefined; }
            : controller.loadOlderHistory}
          retry={state.capacityRetry} onCancelRetry={() => controller.capacityRetry.cancel()}
          editCwd={hub.cliEditor?.cwd ?? (state.selected ? state.projectOverrides[state.selected] : undefined)}
          onEdit={codexActions ? controller.messageEditor.submit : hub.cliEditor?.submit}
          editDisabled={hub.cliEditor?.disabled ?? !canEditMessage(state)}
          onDelete={codexActions ? controller.messageEditor.remove : undefined}
          onFork={codexActions && !hub.attached ? controller.forkConversation : undefined}
          forkDisabled={!canForkConversation(state)}
          onQuote={canQuote ? (quote) => composer.current?.addQuote(quote) ?? false : undefined}
          pendingRequest={state.pendingRequest} footer={<>
          {missingCodex && hub.id && <Installer installer={installer} compact />}
          {!hub.installed && hub.id && <CliInstaller compact />}
          {!!hub.session?.permissions.length && <CliPermissions session={hub.session} busy={cli.state.busy}
            respond={cli.controller.act} />}
          <Approvals events={pending} controller={controller} />
          <AsyncQuestions value={external ? undefined : current} onAnswer={controller.answerAsyncQuestion}
            active={conversationActive}
            disabled={state.connection !== "ready" || state.sending || state.archived || Boolean(state.workspaceBusy)
              || Boolean(state.deleting) || state.compacting === state.selected} />
          <Composer ref={composer} hub={hub} state={hub.view} controller={controller} active={conversationActive}
            acceptBrowserAnnotation={acceptBrowserAnnotation}
            acceptReference={acceptReference && view === 'conversation'}
            hostPicker={hostPicker} cliVersion={installer.version}
            chooseAccount={accountRequired && !external ? accounts.open : undefined} />
        </>} /></ConversationRetryProvider>}
      </div>
      </div>
      {hasLocalBackend && terminal.opened && <Suspense fallback={null}>
        <TerminalPanel panel={terminal} active={workspaceActive} api={terminalApi} notice={terminal.error}
          nativeDrop={nativeSshDrop} empty={terminal.error &&
            <Button onClick={terminal.retry}>{uiText("client.terminal.retry")}</Button>} />
      </Suspense>}
    </div>
    </div>
  </ChatFileReferencesProvider></WebhookDraftContext.Provider></DetailsWorkspace></ImageAnnotationsProvider>
  </TerminalWorkspaceProvider>
  </WorkspaceOperationContext.Provider></DiffTextContext.Provider></ImageAiContext.Provider>
  </DesktopUsageContext.Provider></ToolDetailsContext.Provider></ImageLoaderContext.Provider>;
}
