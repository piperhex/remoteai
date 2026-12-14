import { displayText } from '../../../../shared/localization/uiText';
import { TaskRecoveryPrompt } from '../../../../shared/conversation/recovery/TaskRecoveryPrompt';
import { localRecovery } from '../../../../shared/conversation/recovery/local';
import { CliGuiProvider, useCliGui } from '../../../../shared/cli-gui/context';
import { localCliTransport } from '../../../../shared/cli-gui/localTransport';
import { CliConversationPane } from '../../../../shared/cli-gui/CliConversationPane';
import { CliRuntimeTools } from '../../../../shared/cli-gui/CliRuntimeTools';
import { CliChangesButton } from '../../../../shared/cli-gui/CliChangesButton';
import { CliLocalMessages } from './codexGui/CliLocalMessages';
import { CliLocalComposer } from './codexGui/CliLocalComposer';
import { GuiToolbox } from '../../../../shared/conversation/GuiToolbox';
import { LocalProjectBrowser } from './codexGui/LocalProjectBrowser';
import { localGitClient } from './codexGui/localGitClient';
import { ProjectPicker } from './codexGui/ProjectPicker';
import { dictationClient } from './codexGui/dictation/client';
import { EngineSelector, engineNames } from '../../../../shared/cli-gui/EngineSelector';
import { ImageAiContext } from '../../../../shared/chat/ImageAiContext';
import { DesktopUsageContext } from '../../../../shared/chat/DesktopUsageContext';
import { ToolDetailsContext, localToolDetails } from '../../../../shared/chat/DeferredToolDetails';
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
import { Alert, Button, Popover } from "antd";
import { PanelToggleButton } from '../../../../shared/chat/PanelToggleButton';
import { PanelBottom, PanelLeftClose, PanelLeftOpen, RefreshCw } from "lucide-react";
import { canManageCodexConnection, hasLocalBackend, isDesktopApp } from "../api/backend";
import { getGuiController, retainGuiSession } from "./codexGui/session";
import { canEditMessage } from "../../../../shared/conversation/editMessage";
import { canForkConversation } from "./codexGui/forkConversation";
import { ThreadSidebar, threadTitle } from "./codexGui/ThreadSidebar";
import { Composer, type ComposerHandle } from "./codexGui/Composer";
import { ChatFileReferencesProvider } from '../../../../shared/chat/ChatFileReferences';
import { ImageAnnotationsProvider } from '../../../../shared/chat/ImageAnnotations';
import { Messages } from "./codexGui/Messages";
import { ConversationRetryProvider } from "./codexGui/ConversationRetryProvider";
import { Approvals } from "./codexGui/Approvals";
import { AsyncQuestions } from "./codexGui/AsyncQuestions";
import { Installer } from "../../../../shared/conversation/Installer";
import { CliUpdateIcon } from "../../../../shared/conversation/CliUpdateIcon";
import { GuiSetupAlerts } from "./codexGui/GuiSetupAlerts";
import { useCliInstaller } from "./codexGui/useCliInstaller";
import { DetailsWorkspace } from "../../../../shared/conversation/DetailsWorkspace";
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
  acceptBrowserAnnotation?: boolean;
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
  return <CliGuiProvider transport={localCliTransport} enabled={active}>
    <Workspace {...props} {...(props.focusMode ?? focusMode)} />
  </CliGuiProvider>;
}

function Workspace({ active, acceptBrowserAnnotation, accountPicker, windowControls, plugins, hostPicker, notificationTarget, syncComputers,
  focused, onToggleFocus, accountRequired = false }: CodexGuiPageProps & GuiFocusMode) {
  const language = useGuiLanguage();
  const cli = useCliGui();
  const diffText = useCallback((source: string, values?: Record<string, string | number>) =>
    displayText(source, values, language), [language]);
  const skinStyle = useDreamSkin(active);
  const [controller] = useState(getGuiController);
  const [view, setView] = useState<GuiView>("conversation");
  const external = Boolean(cli && cli.state.engine !== 'codex' && view === 'conversation');
  const { state, visible } = useVisibleGuiState(controller, active, acceptBrowserAnnotation);
  const conversationActive = visible && view === "conversation" && !external;
  const { usage } = useUsageStatus(visible);
  useConversationReadState(conversationActive, controller);
  const openTaskConversation = (threadId: string) => {
    cli?.controller.showCodex();
    setView("conversation");
    controller.filter("", false);
    void controller.select(threadId);
  };
  const composer = useRef<ComposerHandle>(null);
  useOpenNotifiedThread({ target: notificationTarget, ready: active && state.connection === "ready", controller,
    showConversation: () => { cli?.controller.showCodex(); setView("conversation"); } });
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 900);
  const accounts = useOpenGuiAccountMenu(() => setCollapsed(false));
  const error = visibleAccountError(state.error, accountRequired);
  const installer = useCliInstaller(active, controller, true);
  useEffect(retainGuiSession, [controller]);
  useTitleSettings(active, controller.titles.settings);
  useEffect(() => {
    if (isDesktopApp || !installer.version) return;
    if (active || acceptBrowserAnnotation) void controller.connect();
    else controller.suspend();
  }, [active, acceptBrowserAnnotation, controller, installer.version]);
  const current = state.selected ? state.conversations[state.selected] : undefined;
  const thread = current?.thread ?? state.threads.find((entry) => entry.id === state.selected);
  const project = state.selected
    ? state.projectOverrides[state.selected] ?? thread?.cwd ?? "" : state.settings.cwd;
  const workspaceProject = external && cli ? cli.state.selected?.cwd ?? cli.state.cwd : project;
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
  const canQuote = state.connection === "ready" && !state.sending && !state.archived
    && state.compacting !== state.selected;
  return <ToolDetailsContext.Provider value={{ load: localToolDetails, active: conversationActive && state.connection === 'ready' }}>
    <DesktopUsageContext.Provider value={{ usage, visible }}>
    <ImageAiContext.Provider value={{ enabled: conversationActive && canQuote && !state.workspaceBusy,
    send: async (text, source) => {
      const image = await prepareImageEdit(source);
      if (controller.getSnapshot().selected !== state.selected) return false;
      if (!state.selected && controller.getSnapshot().settings.cwd !== state.settings.cwd) return false;
      return controller.send(text, [image]);
    } }}><DiffTextContext.Provider value={diffText}><WorkspaceOperationContext.Provider value={{ busy: Boolean(state.workspaceBusy),
    setBusy: controller.setWorkspaceBusy }}>
    <TerminalWorkspaceProvider panel={hasLocalBackend ? terminal : undefined}>
    <ImageAnnotationsProvider shareWithParent={acceptBrowserAnnotation}>
    <DetailsWorkspace readSavedReview={localGitClient.savedReview} active={workspaceActive}
      selected={external ? `cli:${cli?.state.engine}:${cli?.state.selected?.id ?? 'draft'}` : state.selected}>
    <ChatFileReferencesProvider>
    <div className={`${styles.page} ${collapsed ? styles.collapsed : ""}`}
      data-dream-skin={skinStyle ? "true" : undefined} style={skinStyle}>
    {!collapsed && <ThreadSidebar state={external ? { ...state, selected: null } : state}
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
            {external && cli ? cli.state.selected?.title || uiText(engineNames[cli.state.engine])
              : view === "conversation" && thread ? threadTitle(thread) : GUI_VIEW_TITLES[view]}
          </strong>
        </div>
        <div className={styles.headerActions} data-tauri-drag-region={isDesktopApp || undefined}>
          {isDesktopApp && <AssistanceButton />}
          {isDesktopApp && <MobileConnectionStatus />}
          {external ? <CliRuntimeTools refreshModels={controller.refreshModels} /> : <>{installer.version && <Button type="text" icon={<RefreshCw size={16} />} aria-label={uiText("client.composer.reconnectCodex")}
            disabled={Boolean(running)} loading={state.connection === "connecting"}
            onClick={() => void controller.connect()} />}
          <Popover trigger="click" placement="bottomRight"
            content={<Installer installer={installer} compact running={Boolean(running)} />}
            styles={{ root: { maxWidth: 400 } }}>
            <Button type="text" icon={<CliUpdateIcon version={installer.version} release={installer.release} />}
              aria-label={uiText("client.composer.codexCliUpdates")} />
          </Popover></>}
          {hasLocalBackend && view === "conversation" && <PanelToggleButton icon={<PanelBottom size={16} />}
            label={terminal.open ? uiText("client.chat.hideTerminal") : uiText("client.composer.openTerminal")}
            expanded={terminal.open} active={terminal.tabs.length > 0} onClick={terminal.toggle} />}
          {view === "conversation" && (external ? <CliChangesButton git={localGitClient} cwd={workspaceProject} />
            : <ConversationChangesButton value={current} git={localGitClient} cwd={workspaceProject} threadId={thread?.id} />)}
        </div>
        {focused && windowControls && <div className={styles.focusWindowControls}>{windowControls}</div>}
        <LocalRunningConversations state={state} visible={visible} onSelect={openTaskConversation}
          onOpen={() => setView('conversation')} />
      </header>
      {external && cli && <CliConversationPane cwd={project} dictation={dictationClient} acceptBrowserAnnotation={acceptBrowserAnnotation}
        active={workspaceActive} renderMessages={props => <CliLocalMessages {...props} />}
        renderComposer={props => <CliLocalComposer {...props} />}
        projectPicker={<ProjectPicker value={workspaceProject} projects={state.projects} hostPicker={hostPicker}
          gitEnabled={!cli.state.selected} onBusyChange={controller.setWorkspaceBusy}
          actions={<>
            {isDesktopApp && <GuiToolbox trigger="git" active={workspaceActive} connected={!state.workspaceBusy}
              cwd={workspaceProject} git={localGitClient} />}
            <LocalProjectBrowser cwd={workspaceProject} active={workspaceActive} connected={!state.workspaceBusy} />
          </>}
          active={active} disabled={Boolean(cli.state.selected) || cli.state.busy}
          onChange={cwd => { cli.controller.patch({ cwd }); void cli.controller.loadCatalog(); }}
          onError={cli.controller.report} />} />}
      <div className="cli-gui-codex-content" hidden={external}>
      {accountRequired && view === 'conversation' && installer.version && <GuiAccountNotice className={styles.error} />}
      {error && <Alert className={styles.error} message={formatRemoteError(language, error)}
        type="error" closable onClose={controller.clearError} />}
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
      {!installer.version ? <><Installer installer={installer} />
        <footer className="cli-gui-footer"><EngineSelector active={false} /></footer></> :
        <ConversationRetryProvider controller={controller} state={state}>
        <Messages value={current} selected={state.selected} active={conversationActive}
          positions={controller.readingPositions} onLoadOlder={controller.loadOlderHistory}
          retry={state.capacityRetry} onCancelRetry={() => controller.capacityRetry.cancel()}
          editCwd={state.selected ? state.projectOverrides[state.selected] : undefined}
          onEdit={controller.messageEditor.submit} editDisabled={!canEditMessage(state)}
          onDelete={controller.messageEditor.remove}
          onFork={controller.forkConversation} forkDisabled={!canForkConversation(state)}
          onQuote={canQuote ? (quote) => composer.current?.addQuote(quote) ?? false : undefined}
          pendingRequest={state.pendingRequest} footer={<>
          <Approvals events={pending} controller={controller} />
          <AsyncQuestions value={current} onAnswer={controller.answerAsyncQuestion} active={conversationActive}
            disabled={state.connection !== "ready" || state.sending || state.archived || Boolean(state.workspaceBusy)
              || Boolean(state.deleting) || state.compacting === state.selected} />
          <Composer ref={composer} state={state} controller={controller} active={conversationActive}
            acceptBrowserAnnotation={acceptBrowserAnnotation && !external}
            hostPicker={hostPicker} cliVersion={installer.version} chooseAccount={accountRequired ? accounts.open : undefined} />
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
  </ChatFileReferencesProvider></DetailsWorkspace></ImageAnnotationsProvider>
  </TerminalWorkspaceProvider>
  </WorkspaceOperationContext.Provider></DiffTextContext.Provider></ImageAiContext.Provider>
  </DesktopUsageContext.Provider></ToolDetailsContext.Provider>;
}
