import { withGuiToolWatch } from '../../../../../shared/remote-chat/toolUpdates';
import { watchLocalGuiTool } from '../../api/guiToolUpdates';
import { useSyncExternalStore } from 'react';
import { RunningConversations } from '../../../../../shared/conversation/RunningConversations';
import { localRunningConversations } from '../../../../../shared/conversation/runningConversationEntries';
import type { GuiState } from '../../../../../shared/conversation/types';
import { guiSidebar } from './sidebarBridge';
import { phoneThreads } from '../../../../../shared/conversation/phoneThreads';
import { loadConversationMetrics } from '../../api/conversationMetrics';
import { guiApi } from '../../../../../shared/conversation/api';
import type { ReadRunningAgents } from '../../../../../shared/conversation/runningAgents/model';

const readAgents: ReadRunningAgents = threadIds => guiApi.request({ operation: 'runningAgents', threadIds });
withGuiToolWatch(readAgents, watchLocalGuiTool);

export function LocalRunningConversations({ state, visible, onSelect, onOpen }: {
  state: GuiState; visible: boolean; onSelect: (id: string) => void; onOpen: () => void;
}) {
  const sidebar = useSyncExternalStore(guiSidebar.subscribe, guiSidebar.snapshot);
  const entries = localRunningConversations(state, sidebar)
    .filter(entry => phoneThreads.matches(entry.id, state.phone?.deviceId));
  return <RunningConversations threads={state.threads} entries={entries}
    selected={state.selected} readAgents={readAgents}
    readMetrics={visible && state.connection === 'ready' ? loadConversationMetrics : undefined}
    disabled={state.sending} onSelect={onSelect} onOpen={onOpen} />;
}
