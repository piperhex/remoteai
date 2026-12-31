import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { AgentView } from '../../../../../shared/chat/discovery/agentContext';
import { AgentWindow } from '../../../../../shared/chat/discovery/AgentWindow';
import { ChatController } from '../../../../../shared/remote-chat/client/controller';
import { ConnectedChat } from '../../../../../shared/remote-chat/views/ConnectedChat';
import { createBrowserHistoryVersions } from '../../../../../shared/remote-chat/browserHistory';
import { useActiveChatPolicy } from '../../../../../shared/remote-chat/useActiveChatPolicy';
import type { GuiCloudIdentity, GuiComputer } from '../../../../../shared/conversation/remote/types';
import { isDesktopApp } from '../../api/backend';
import { readClipboardImages } from '../codexGui/clipboardImages';
import { readDroppedFiles, subscribeFileDrop } from '../codexGui/fileDrop';
import { RemoteFileEnvironment } from '../codexGui/remote/RemoteFileEnvironment';
import { useRemoteGui } from '../codexGui/remote/useRemoteGui';
import type { useGuiComputers } from '../codexGui/remote/useGuiComputers';
import { localAgentConnection } from './localAgentConnection';

type Computers = ReturnType<typeof useGuiComputers>;
const nativeFileDrop = { subscribe: subscribeFileDrop, readFiles: readDroppedFiles };

export function DesktopAgent({ computers }: { computers: Computers }) {
  const { identity, current, phone, localAgents } = computers;
  const device = localAgents?.current ?? current;
  const host = JSON.stringify([identity, device?.deviceId, phone?.deviceId, !!localAgents?.current]);
  return <AgentWindow host={host}>{view => device && identity
    ? <RemoteAgent view={view} device={device} identity={identity} localAgent={!!localAgents?.current} phone={phone} />
    : <LocalAgent view={view} phone={phone} />}</AgentWindow>;
}

interface Props { view: AgentView; phone?: GuiComputer }

function RemoteAgent({ view, phone, device, identity, localAgent }: Props & {
  device: GuiComputer; identity: GuiCloudIdentity; localAgent: boolean;
}) {
  const chat = useRemoteGui(identity, device.deviceId, view.active, {
    phone, drafts: view.session.drafts, selected: true, documentChat: true, localAgent,
  });
  return <RemoteFileEnvironment controller={chat.controller} ready={chat.state.ready}
    threadId={chat.state.selected?.id ?? null} deviceId={phone?.deviceId ?? device.deviceId}>
    <AgentConversation view={view} chat={chat} device={device} phone={phone} />
  </RemoteFileEnvironment>;
}

function LocalAgent({ view, phone }: Props) {
  const controller = useMemo(() => {
    const value = new ChatController(localAgentConnection, undefined, createBrowserHistoryVersions(),
      { drafts: view.session.drafts });
    value.deferToolDetails = value.pagedTurnReviews = value.deferProcessDetails = value.documentChat = true;
    return value;
  }, [view.session]);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  useActiveChatPolicy(view.active, state.mode);
  useEffect(() => controller.setPhone(phone), [controller, phone]);
  useEffect(() => { controller.start(); return () => controller.stop(); }, [controller]);
  useEffect(() => {
    if (view.active && state.ready) void controller.refreshSelected();
  }, [view.active, state.ready, controller]);
  return <AgentConversation chat={{ controller, state, foreground: true }} view={view} phone={phone} />;
}

function AgentConversation({ chat, view, device, phone }: Props & {
  chat: ReturnType<typeof useRemoteGui>; device?: GuiComputer;
}) {
  return <ConnectedChat chat={chat} agent={view} active={view.active} device={device} phone={phone}
    devices={[]} email="" scope={view.session.key} chooseDevice={() => {}}
    readClipboardImages={isDesktopApp ? readClipboardImages : undefined}
    nativeFileDrop={isDesktopApp ? nativeFileDrop : undefined} />;
}
