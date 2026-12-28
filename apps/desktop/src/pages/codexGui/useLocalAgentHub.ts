import { useCallback, useMemo } from 'react';
import { useAgentHub } from '../../../../../shared/cli-gui/useAgentHub';
import { localProjectPaths } from '../../../../../shared/cli-gui/projectChoices';
import { localToolDetails } from '../../../../../shared/chat/DeferredToolDetails';
import { loadImage } from '../../../../../shared/conversation/useImageSource';
import type { Conversation, GuiState } from '../../../../../shared/conversation/types';
import type { GuiController } from './controller';

export function useLocalAgentHub(state: GuiState, controller: GuiController) {
  const id = state.selected ?? undefined;
  const current = id ? state.conversations[id] : undefined;
  const thread = current?.thread ?? state.threads.find(item => item.id === id);
  const cwd = id ? state.projectOverrides[id] ?? thread?.cwd ?? '' : state.settings.cwd;
  const codex = useMemo(() => current ? { ...current.thread, turns: current.turns } : thread, [current, thread]);
  const select = useCallback((key?: string) => {
    if (key) void controller.select(key);
    else controller.newConversation();
  }, [controller]);
  const hub = useAgentHub({ id, cwd, thread: codex, hasOlder: current?.historyPage?.hasMore,
    recoveredDrafts: controller.messageEditor.recoveredDrafts,
    accountModels: state.modelCatalogLoading ? undefined : state.models,
    locked: Boolean(state.sending || state.archived || state.workspaceBusy || state.deleting || state.forking
      || state.compacting || current?.activeTurn || state.goalBusy || id && (!current || state.queued[id]?.length
        || state.approvals.some(event => event.params.threadId === id))),
    toolDetails: localToolDetails, interrupt: controller.interrupt, loadOlder: controller.loadOlderHistory, select,
    create: controller.createHubThread, selected: () => controller.getSnapshot().selected ?? undefined,
    send: (input, context) => {
      const { text, images = [], skills = [], attachments } = input;
      if (context) return controller.sendHandoff({ text, images, skills, attachments }, context);
      return controller.send(text, images, skills, attachments);
    },
  });
  const image = useCallback((key: string, source: string, variant: 'thumbnail' | 'original') =>
    hub.controller.imageOwner(source) ? hub.controller.loadImage(key, source)
      : loadImage(hub.codexId ?? key, source, variant), [hub.controller, hub.codexId]);
  const visible = useMemo((): Conversation | undefined => {
    if (!hub.attached) return current;
    if (!hub.thread) return undefined;
    const turns = hub.thread.turns ?? [];
    return { ...(!hub.external && current), thread: hub.thread, turns,
      activeTurn: turns.find(turn => turn.status === 'inProgress')?.id ?? null,
      tokens: hub.external ? 0 : current?.tokens ?? 0, error: hub.external ? '' : current?.error ?? '',
      historyPage: { ...current?.historyPage, hasMore: hub.hasOlder } };
  }, [hub.attached, hub.external, current, hub.thread, hub.hasOlder]);
  const cli = hub.state;
  const projects = useMemo(() => localProjectPaths(state, cli), [state.projects, state.pinnedProjects,
    state.threads, state.projectOverrides, state.archived, cli.sessions, cli.projects, cli.archived]);
  const settings = hub.external
    ? { ...state.settings, model: cli.model, effort: cli.effort, cwd: hub.cwd } : state.settings;
  const view: GuiState = !hub.attached && !hub.external ? { ...state, projects } : {
    ...state, projects, selected: hub.id, settings, sending: state.sending || cli.busy,
    archived: cli.origin?.archived ?? state.archived,
    conversations: hub.id && visible ? { ...state.conversations, [hub.id]: visible } : state.conversations,
    ...(hub.external && { connection: 'ready', models: hub.models, modelSettingsLoading: false,
      modelCatalogLoading: !hub.ready || Boolean(cli.catalog?.usesGuiModels && state.modelCatalogLoading),
      modelCatalogError: cli.catalog?.usesGuiModels ? state.modelCatalogError : undefined }),
  };
  return { ...hub, image, view, visible, project: cwd };
}
