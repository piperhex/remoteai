import { ComposerModeControl } from '../../../../../shared/conversation/ComposerModeControl';
import { localBrowserClient } from '../../../../../shared/file-preview/workspace/browserClient';
import { hubServiceIds, hubSpeedThreadId } from '../../../../../shared/cli-gui/hubSession';
import { EngineSelector } from '../../../../../shared/cli-gui/EngineSelector';
import { AgentAccess } from '../../../../../shared/cli-gui/CliModePicker';
import { useQueueEditor } from '../../../../../shared/remote-chat/client/useQueueEditor';
import type { AgentHub } from '../../../../../shared/cli-gui/useAgentHub';
import modeStyles from './AccessPicker.module.less';
import { readCodexServiceStatus } from '../../api/codexServiceStatus';
import { uiText } from "../../../../../shared/localization/uiText";
import {
  forwardRef, useContext, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore, type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { isDesktopApp } from "../../api/backend";
import { desktopSshProfiles } from '../../api/sshProfiles';
import { useComposerMode } from "../../../../../shared/remote-chat/client/useComposerMode";
import { ComposerAddMenu } from "./ComposerAddMenu";
import { ComposerFilesDialog } from "./ComposerFilesDialog";
import { ComposerReferences } from "./ComposerReferences";
import { ComposerQuotes } from "./ComposerQuotes";
import type { ReplyQuote } from "../../../../../shared/conversation/replyQuotes";
import { GoalDialog } from "./GoalDialog";
import { AccessPicker } from "./AccessPicker";
import { ComposerSubmit } from "./ComposerSubmit";
import { ComposerDictation } from "./ComposerDictation";
import type { GuiController } from "./controller";
import type { AccessMode, GuiState } from "../../../../../shared/conversation/types";
import { useComposerDrop } from './useComposerDrop';
import { IMAGE_TYPES, useComposerDraft } from "./useComposerDraft";
import { ModelPicker } from "./ModelPicker";
import { ChooseGuiAccount } from '../../../../../shared/conversation/GuiAccountPrompt';
import { modelSelectionError } from "../../../../../shared/conversation/modelSelection";
import { UsageStatus } from "./UsageStatus";
import { DesktopUsageContext } from '../../../../../shared/chat/DesktopUsageContext';
import { useConversationMetrics } from '../../../../../shared/remote-chat/client/useConversationMetrics';
import { loadConversationMetrics } from '../../api/conversationMetrics';
import { ConversationTokenStatus } from './ConversationTokenStatus';
import { ProjectPicker } from "./ProjectPicker";
import { guiSidebar } from './sidebarBridge';
import { localProjectRunning } from '../../../../../shared/conversation/projectBranchActivity';
import { GuiToolbox } from "../../../../../shared/conversation/GuiToolbox";
import { useLocalGitDownloads } from '../../downloads/localGitDownloads';
import { LocalProjectBrowser } from './LocalProjectBrowser';
import { useComposerFileReferences } from '../../../../../shared/chat/ChatFileReferences';
import { useReceiveWebhookDraft } from '../../../../../shared/webhooks/useWebhookDraft';
import { draftUpload, useDownloadedFileReceiver } from '../../../../../shared/chat/DownloadedFileContext';
import { useComposerImageAnnotations } from '../../../../../shared/chat/ImageAnnotations';
import { localGitClient } from "./localGitClient";
import { SkillInput, type SkillInputHandle } from "./SkillInput";
import { useNextPromptSuggestion } from './useNextPromptSuggestion';
import { compactCommand } from "./composerOptions";
import { QueuedMessages } from "./QueuedMessages";
import { RunningChangesSummary } from "./RunningChangesSummary";
import styles from "../../../../../shared/conversation/styles.module.less";

export interface ComposerHandle { addQuote: (quote: ReplyQuote) => boolean }

export const Composer = forwardRef<ComposerHandle, {
  acceptReference?: boolean;
  state: GuiState; controller: GuiController; active: boolean; acceptBrowserAnnotation?: boolean; hostPicker?: ReactNode;
  cliVersion?: string | null; chooseAccount?: () => void; hub?: AgentHub;
}>(function Composer({ state, controller, active, acceptBrowserAnnotation, acceptReference,
  hostPicker, cliVersion, chooseAccount, hub }, ref) {
  useLocalGitDownloads();
  const fileInput = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const dropTarget = useRef<HTMLDivElement>(null);
  const skillInput = useRef<SkillInputHandle>(null);
  const key = state.selected ?? (state.phone ? `phone:${state.phone.deviceId}:${state.settings.cwd}`
    : `new:${state.settings.cwd}`);
  const [dialog, setDialog] = useState<"files" | "goal" | null>(null);
  const [dictating, setDictating] = useState(false);
  const usageSnapshot = useContext(DesktopUsageContext);
  const { codexId, contextId, metricsId } = hubServiceIds(hub?.state, state.selected);
  const speedThreadId = hubSpeedThreadId(hub?.state, state.selected);
  const codexActions = hub?.codexActions ?? true;
  const metrics = useConversationMetrics(loadConversationMetrics, metricsId, active && state.connection === 'ready');
  const workspaceBusy = Boolean(state.workspaceBusy);
  const { draft, reading: draftReading, editContent, appendDictation, editImage, addImages,
    paste, pasteKeyDown, send: sendDraft, addAttachments, removeAttachment, addQuote, removeQuote,
    clearQuotes, editQueued, restoreQueued, addAnnotatedImage }
    = useComposerDraft(key, controller, hub);
  // Creating a goal first creates its conversation; keep the form until the goal request succeeds.
  useEffect(() => { if (!controller.getSnapshot().goalBusy || !active) setDialog(null); }, [key, active, controller]);
  const current = state.selected ? state.conversations[state.selected] : undefined;
  const thread = current?.thread ?? state.threads.find((entry) => entry.id === state.selected);
  const project = hub?.cwd ?? (state.selected
    ? state.projectOverrides[state.selected] ?? thread?.cwd ?? "" : state.settings.cwd);
  const running = Boolean(current?.activeTurn);
  const mode = useComposerMode({
    threadId: state.selected, sending: Boolean(state.goalBusy || state.sending), running,
    enabled: codexActions, planSupported: codexActions, report: key => controller.report(uiText(key)),
    consume: () => { editContent({ text: "", mentions: [] }); skillInput.current?.focus(); },
  });
  const sidebar = useSyncExternalStore(guiSidebar.subscribe, guiSidebar.snapshot);
  const projectRunning = localProjectRunning(project, state, sidebar, hub?.state);
  const agentQueue = hub?.queue;
  const queueThread = hub?.external ? state.selected : codexId;
  const queuedMessages = agentQueue?.messages ?? (queueThread ? state.queued[queueThread] ?? [] : []);
  const disabled = workspaceBusy || state.connection !== "ready" || state.sending || state.archived
    || state.compacting === state.selected;
  const drop = useComposerDrop({ target: dropTarget, selected: state.selected, active,
    disabled: disabled || draftReading || !!dialog, addAttachments, addImages,
    setProject: controller.setProject, report: controller.report, focus: () => skillInput.current?.focus() });
  const reading = draftReading || drop.reading || dictating;
  useReceiveWebhookDraft({
    active: active && !disabled && !reading && !dialog && !hub?.external && !state.phone,
    threadId: state.selected, cwd: project,
    add: file => addAttachments([draftUpload(draft.attachments ?? [], file)]),
    failed: () => controller.report(uiText('client.webhooks.draftFailed')),
    focus: () => { mode.exit(); skillInput.current?.focus(); },
  });
  useDownloadedFileReceiver({
    scope: JSON.stringify([key, project]),
    mode: acceptReference && !disabled && !reading && !dialog && !mode.goal ? 'relay' : undefined,
    add: file => addAttachments([draftUpload(draft.attachments ?? [], file)]),
  });
  useComposerImageAnnotations({ scope: `${key}:${project}`, mode: 'direct',
    browser: { client: localBrowserClient, threadId: state.selected, add: addQuote },
    enabled: !!(active || acceptBrowserAnnotation) && !disabled && !reading && !mode.goal,
    add: addAnnotatedImage, focus: () => skillInput.current?.focus() });
  useComposerFileReferences({ scope: `${key}:${project}`,
    enabled: active && !disabled && !reading && !mode.goal,
    add: reference => addAttachments([reference]), addQuote, focus: () => skillInput.current?.focus() });
  const hasDraft = Boolean(draft.text.trim() || draft.images.length
    || draft.attachments?.length || draft.quotes?.length);
  const suggestion = useNextPromptSuggestion(state, { active: active && !hub?.external && !hub?.state.origin,
    blocked: Boolean(draft.text || hasDraft || reading || mode.current || dialog) });
  useImperativeHandle(ref, () => ({ addQuote: (quote) => {
    if (disabled || !active || !current?.turns.some((turn) => turn.items.some((item) =>
      item.id === quote.messageId && item.type === "agentMessage"))) return false;
    if (!addQuote(quote)) return false;
    skillInput.current?.focus();
    return true;
  } }));
  const goal = codexActions && codexId ? state.goals?.[codexId] : null;
  const canSend = !chooseAccount && !disabled && !reading && !state.modelSettingsLoading && !state.modelCatalogLoading
    && !modelSelectionError(state.models, state.settings) && hasDraft;
  const send = async () => {
    if (!canSend || drop.isReading()) return;
    const message = mode.prepare(draft.text);
    if (message) await sendDraft({ mode: message.mode, text: message.text, onAccepted: mode.accepted });
  };
  const queueEditor = useQueueEditor({ threadId: key, queue: agentQueue,
    restore: message => { mode.restore(message); restoreQueued(message); },
    disabled: disabled || reading || !active || hasDraft });
  const editQueuedMessage = (id: string) => {
    if (agentQueue) { void queueEditor.edit(id); return; }
    if (disabled || reading || !active) return;
    let restored = false;
    flushSync(() => { restored = editQueued(id, mode.restore); });
    if (restored) skillInput.current?.focus();
  };
  return <div ref={dropTarget} className={styles.composerWrap}>
    <RunningChangesSummary value={current} />
    <ProjectPicker value={project}
      projects={state.projects} hostPicker={hostPicker} running={running} active={active} dropState={drop}
      actions={<>
        {isDesktopApp && <GuiToolbox trigger="git" active={active} connected={!workspaceBusy}
          cwd={project} git={localGitClient} />}
        <LocalProjectBrowser cwd={project} active={active} connected={!workspaceBusy && state.connection === 'ready'} />
      </>}
      disabled={running || state.sending || state.archived || workspaceBusy || reading || !!hub?.attached}
      draft={!state.selected && !hub?.attached} projectRunning={projectRunning}
      branchDisabled={state.sending || state.archived || workspaceBusy || hub?.state.busy === true}
      onBusyChange={controller.setWorkspaceBusy}
      onChange={controller.setProject} onError={controller.report} />
    {queueThread && <QueuedMessages threadId={queueThread} messages={queuedMessages}
      running={running} connected={state.connection === "ready" && !agentQueue?.disabled}
      queue={agentQueue ? {
        move: (_, id, direction) => { void agentQueue.act(direction === 'up' ? 'queueMoveUp' : 'queueMoveDown', id); },
        remove: (_, id) => { void agentQueue.act('queueRemove', id); },
        flush: () => agentQueue.act('queueFlush'),
      } : controller.queue}
      editDisabled={agentQueue ? queueEditor.editDisabled : disabled || reading || !active}
      onEdit={editQueuedMessage} />}
    <div ref={composer} className={styles.composer} {...drop.handlers}
      data-file-dragging={drop.dragging || undefined}>
      <ComposerReferences key={key} items={draft.attachments ?? []} images={draft.images} disabled={disabled}
        active={active} onRemove={removeAttachment} onEdit={editImage} />
      <ComposerQuotes quotes={draft.quotes ?? []} draftKey={key} active={active} disabled={disabled}
        onRemove={removeQuote} onClear={() => { clearQuotes(); skillInput.current?.focus(); }} />
      <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(",")} multiple hidden disabled={disabled}
        aria-label={uiText("client.composer.chooseImages")} onChange={(event) => {
          addImages(Array.from(event.target.files ?? [])); event.target.value = "";
        }} />
      <SkillInput ref={skillInput} value={draft} draftKey={key} cwd={project} active={active}
        suggestion={suggestion.text} onUserInput={suggestion.dismiss} onInputEnd={suggestion.restore}
        conversations={state} onConversation={(reference) => addAttachments([reference])}
        onCoze={(reference) => addAttachments([reference])}
        onComputer={reference => addAttachments([reference])}
        sshProfiles={desktopSshProfiles} onSsh={reference => addAttachments([reference])}
        onFile={(reference) => addAttachments([reference])}
        connected={state.connection === "ready"} disabled={disabled}
        compact={codexActions ? compactCommand(state, () => void controller.compact()) : undefined}
        goal={codexActions ? { enabled: !disabled, run: () => mode.enter('goal') } : undefined}
        plan={codexActions ? { enabled: !disabled, run: () => mode.enter('plan') } : undefined}
        placeholder={state.archived ? uiText("client.composer.restoreThisConversationToContinue") : mode.goal
          ? uiText("client.chat.describeYourGoal") : mode.plan ? uiText("client.composer.planPlaceholder")
          : uiText("client.fileReferences.describeATaskFilesConversationsSkillsCoze")}
        onChange={editContent} onPaste={paste} onPasteKeyDown={pasteKeyDown} onSend={() => void send()} />
      <div className={styles.composerControls}>
        <ComposerAddMenu cwd={project} active={active} disabled={disabled} anchor={composer}
          onFiles={() => setDialog("files")} onGoal={codexActions ? () => setDialog("goal") : undefined}
          onPlugin={(plugin) => addAttachments([plugin])} onSkill={(skill) => skillInput.current?.addSkill(skill)} />
        <div className={styles.composerSecondary}>
          {hub?.external ? <AgentAccess classes={{ trigger: modeStyles.trigger, panel: modeStyles.panel,
            heading: modeStyles.heading, option: modeStyles.option, copy: modeStyles.copy, check: modeStyles.check }} />
            : <AccessPicker value={state.settings.access}
              disabled={Boolean(state.modelSettingsLoading)}
              onChange={(access: AccessMode) => controller.settings({ access })} />}
        </div>
        {codexActions && <ComposerModeControl mode={mode.current} hasGoal={!!goal} translate={uiText}
          disabled={disabled || Boolean(state.goalBusy)}
          exit={() => { mode.exit(); skillInput.current?.focus(); }}
          viewGoal={() => setDialog('goal')}
          removeGoal={async () => {
            if (codexId && await controller.goals.clear(codexId)) skillInput.current?.focus();
          }} />}
        <div className={styles.modelControls}>
          <div className={styles.composerSecondary}>
            <UsageStatus active={active} threadId={contextId} tokenUsage={current?.tokenUsage}
              tokens={hub?.external ? undefined : current?.tokens} metrics={metrics} />
          </div>
          {chooseAccount ? <ChooseGuiAccount onClick={chooseAccount} /> :
          <ModelPicker models={state.models} model={state.settings.model} effort={state.settings.effort}
            active={active} speedThreadId={speedThreadId}
            error={state.modelCatalogError}
            canRestart={state.connection === "ready" && (!hub?.external || hub.state.catalog?.usesGuiModels)}
            onRetry={() => hub?.external && !hub.state.catalog?.usesGuiModels ? hub.controller.loadCatalog()
              : controller.refreshModels().catch(controller.report)}
            disabled={state.connection !== "ready" || Boolean(state.modelCatalogLoading)}
            onChange={hub?.external ? hub.controller.patch : controller.settings} />}
          <ComposerDictation key={`dictation:${key}`} active={active && !disabled} disabled={disabled || !active}
            onBusyChange={setDictating}
            onText={(text) => { flushSync(() => appendDictation(text)); skillInput.current?.focus(); }} />
          <ComposerSubmit state={state} controller={controller} canQueue={!!agentQueue}
            stop={hub?.external ? hub.interrupt : undefined}
            modeActive={!!mode.current}
            hasDraft={hasDraft} reading={reading || workspaceBusy || !!chooseAccount
              || Boolean(state.modelSettingsLoading || state.modelCatalogLoading)} onSend={send} />
        </div>
      </div>
    </div>
    <div className={`${styles.composerHint} cs-usage-footer-container`}>
      <EngineSelector version={cliVersion} locked={!!mode.current} read={readCodexServiceStatus} active={active} />
      <ConversationTokenStatus threadId={metricsId} metrics={metrics}
        turns={current?.turns} active={active && state.connection === 'ready'} usage={usageSnapshot.usage} /></div>
    {dialog === "files" && <ComposerFilesDialog onAdd={addAttachments} onImages={() => fileInput.current?.click()}
      onClose={() => setDialog(null)} onError={controller.report} />}
    {dialog === "goal" && <GoalDialog state={state} controller={controller} onClose={() => setDialog(null)} />}
  </div>;
});
