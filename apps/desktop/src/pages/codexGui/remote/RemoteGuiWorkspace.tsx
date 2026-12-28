import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ReportSshHost } from '../../../../../../shared/terminal/workspace/useSshHosts';
import type { ReportToolHost } from '../../discovery/ToolHost';
import { ConfigProvider } from 'antd';
import { ConnectedChat } from '../../../../../../shared/remote-chat/views/ConnectedChat';
import { FocusModeButton, type GuiFocusMode } from '../../../../../../shared/conversation/FocusModeButton';
import { RemoteAccountPicker } from '../../../../../../shared/conversation/remote/RemoteAccountPicker';
import { useChatTarget } from '../../../../../../shared/remote-chat/useChatTarget';
import { useRemoteDeviceConnection } from '../../../../../../shared/remote-chat/deviceConnections';
import { chatStorageId } from '../../../../../../shared/remote-chat/devices';
import { useRemoteGui } from './useRemoteGui';
import { localProjectConnection } from '../../discovery/localAgentConnection';
import type { GuiCloudIdentity, GuiComputer, GuiComputerNavigation } from '../../../../../../shared/conversation/remote/types';
import { useDreamSkin } from '../useDreamSkin';
import { RemoteGuiSidebar } from './RemoteGuiSidebar';
import { RemoteGuiProject } from '../../../../../../shared/conversation/remote/RemoteGuiProject';
import { readClipboardImages } from '../clipboardImages';
import { readDroppedFiles, subscribeFileDrop } from '../fileDrop';
import { isDesktopApp } from '../../../api/backend';
import { hasLocalBackend } from '../../../../../../shared/platform/localBackend';
import { useRemoteTerminalPanel } from '../../../../../../shared/remote-chat/useRemoteTerminalPanel';
import { TerminalWorkspaceProvider } from '../../../../../../shared/terminal/TerminalWorkspaceProvider';
import { remoteTerminalApi } from './terminalApi';
import { nativeSshDrop } from '../../../../../../shared/terminal/views/sshDrop';
import { useTerminalLinkTunnels } from '../terminal/useTerminalLinkTunnels';
import { RemoteGuiTools } from '../../../../../../shared/conversation/remote/RemoteGuiTools';
import { useRemoteCliInstaller } from '../../../../../../shared/conversation/remote/useRemoteCliInstaller';
import { GuiRemoteDesktop } from '../../../../../../shared/conversation/GuiRemoteDesktop';
import styles from '../../../../../../shared/conversation/styles.module.less';
import './remoteGui.less';
import { useDesktopDownloads } from '../../../downloads/useDesktopDownloads';
import { RemoteFileEnvironment } from './RemoteFileEnvironment';
import { PortForwarding } from '../portForwarding/PortForwarding';
import { RemoteUserMessage } from './RemoteUserMessage';
import { RemoteConversationSync } from './RemoteConversationSync';
import { RemoteGuiSettingsDialog } from './RemoteGuiSettingsDialog';
import { textOnlyChat } from '../../../../../../shared/conversation/imageGeneration';
import { uiText } from '../../../../../../shared/localization/uiText';
import { RemotePetGate } from '../../../taskPet/PetGate';
import type { ThreadNavigation } from '../useNotificationNavigation';

const TerminalPanel = lazy(() => import('../../../../../../shared/terminal/views/TerminalPanel'));
const nativeFileDrop = { subscribe: subscribeFileDrop, readFiles: readDroppedFiles };

export default function RemoteGuiWorkspace(props: {
  acceptReference?: boolean;
  acceptBrowserAnnotation?: boolean; selected?: boolean; disconnect?: () => void; localAgent?: boolean;
  active: boolean; identity: GuiCloudIdentity; device: GuiComputer; computers: GuiComputerNavigation;
  privacyMode: boolean; focusMode: GuiFocusMode; windowControls?: ReactNode;
  onSshHost?: ReportSshHost;
  onToolHost?: ReportToolHost;
  taskRequest?: ThreadNavigation;
}) {
  const { active, identity, device, computers } = props;
  const [syncing, setSyncing] = useState(false);
  const target = useChatTarget(props.selected ?? active, computers.phone, device.deviceId);
  const { phone } = target;
  const chat = useRemoteGui(identity, device.deviceId, active, { ...target, localAgent: props.localAgent,
    localConnection: device.deviceId === computers.localDevice?.deviceId ? localProjectConnection : undefined });
  useRemoteDeviceConnection({ hostId: device.deviceId, mode: chat.state.mode, target,
    disconnect: props.disconnect, chooseHost: () => computers.choose(device) });
  const [workspaceCwd, setWorkspaceCwd] = useState('');
  const installer = useRemoteCliInstaller(chat.controller.guiTools,
    active && (chat.state.mode === 'direct' || chat.state.mode === 'relay'));
  const scope = JSON.stringify([identity.baseUrl, identity.userId, device.deviceId]);
  const { ready, portManagerSupported, androidDisplaySupported, connectionIssue } = chat.state;
  useEffect(() => {
    if (!props.onToolHost) return;
    const { android, ports } = chat.controller.guiTools;
    props.onToolHost({ scope, android, ports, ready, portManagerSupported, androidDisplaySupported, connectionIssue });
    return () => props.onToolHost?.();
  }, [props.onToolHost, scope, chat.controller, ready,
    portManagerSupported, androidDisplaySupported, connectionIssue]);
  useDesktopDownloads({ identity, device, controller: chat.controller });
  const project = chat.controller.projectClients.forWorkspace(workspaceCwd);
  const client = project.tools.terminal;
  const terminal = useRemoteTerminalPanel({ client, connected: chat.state.ready, cwd: project.cwd });
  const resolveLink = useTerminalLinkTunnels(client);
  const terminalApi = useMemo(() => remoteTerminalApi(client, resolveLink), [client, resolveLink]);
  const host = chat.controller.guiTools.terminal;
  const resolveHostLink = useTerminalLinkTunnels(host);
  const hostApi = useMemo(() => remoteTerminalApi(host, resolveHostLink), [host, resolveHostLink]);
  useEffect(() => {
    props.onSshHost?.(device.deviceId, { deviceId: device.deviceId, name: device.name, api: hostApi,
      ready: chat.state.ready,
      error: chat.state.connectionIssue });
    return () => props.onSshHost?.(device.deviceId);
  }, [hostApi, device.deviceId, device.name, chat.state.ready, chat.state.connectionIssue, props.onSshHost]);
  const skinStyle = useDreamSkin(active);
  const workspace = useRef<HTMLElement>(null);
  const popupContainer = useCallback(() => workspace.current ?? document.body, []);
  const accountPicker = <RemoteAccountPicker active={active} ready={chat.state.ready}
    client={chat.controller.guiAccounts}
    computers={computers} privacyMode={props.privacyMode}
    renderSettings={onClose => <RemoteGuiSettingsDialog client={chat.controller.guiTools.settings}
      textOnly={textOnlyChat(chat.state.models, chat.state.settings.model)}
      privacyMode={props.privacyMode} onClose={onClose} />} />;
  return <section ref={workspace} className={`${styles.page} chat-page gui-remote-workspace`}
    data-dream-skin={skinStyle ? 'true' : undefined} style={skinStyle}
    aria-label={uiText("client.agentHub.workspace", { device: device.name })}>
    <ConfigProvider getPopupContainer={popupContainer}>
    <RemotePetGate identity={identity} device={device} state={chat.state} controller={chat.controller} />
    <TerminalWorkspaceProvider panel={terminal}>
    <RemoteFileEnvironment controller={chat.controller} ready={chat.state.ready}
      cwd={project.deviceId === undefined ? undefined : workspaceCwd}
      threadId={chat.state.selected?.id ?? null} deviceId={phone?.deviceId ?? device.deviceId}>
    <ConnectedChat acceptBrowserAnnotation={props.acceptBrowserAnnotation}
      acceptDownload={props.acceptReference && props.selected}
      chat={chat} active={active} device={device} devices={computers.devices} email="" desktopDiffs
      requestedThread={props.taskRequest?.deviceId === device.deviceId ? props.taskRequest : undefined}
      workspacePage={syncing ? { title: uiText('client.workspaceSettings.conversationSync'),
        onClose: () => setSyncing(false),
        content: <RemoteConversationSync identity={identity} devices={computers.devices} device={device} active={active}
          onSynced={() => { void chat.controller.list(); }} /> } : undefined}
      cliVersion={installer.version}
      renderUserMessage={props => <RemoteUserMessage {...props} state={chat.state}
        controller={chat.controller} active={active} />}
      scope={chatStorageId(scope, phone)} phones={computers.phones} phone={phone}
      draggableHeader={isDesktopApp} scrollableComposer onWorkspaceChange={setWorkspaceCwd}
      localSystem={computers.localSystem} chooseLocal={target => computers.choose(null, target)}
      deviceRefresh={computers}
      chooseDevice={(id, target) => { const device = computers.devices.find((entry) => entry.deviceId === id);
        if (device) computers.choose(device, target); }}
      headerConnectionActions={<>
        {hasLocalBackend && <PortForwarding client={chat.controller.guiTools.files} scope={scope}
          active={active} connected={chat.state.ready} />}
        <GuiRemoteDesktop client={chat.controller.guiTools.desktop} active={active}
          connected={chat.state.mode === 'direct' || chat.state.mode === 'relay'} /></>}
      headerActions={<>
        <RemoteGuiTools controller={chat.controller} state={chat.state} active={active}
        installer={installer} terminal={terminal} settings={null} />
        <span className="gui-remote-focus"><FocusModeButton {...props.focusMode} /></span></>}
      headerEnd={props.focusMode.focused && props.windowControls
        && <div className={styles.focusWindowControls}>{props.windowControls}</div>}
      conversationFooter={(terminal.open || terminal.tabs.length > 0) && <Suspense fallback={null}>
        <TerminalPanel panel={terminal} active={active && !syncing} api={terminalApi} notice={terminal.error}
          nativeDrop={isDesktopApp ? nativeSshDrop : undefined} />
      </Suspense>}
      readClipboardImages={isDesktopApp ? readClipboardImages : undefined}
      nativeFileDrop={isDesktopApp ? nativeFileDrop : undefined}
      composerHeader={<RemoteGuiProject state={chat.state} controller={chat.controller} computers={computers}
        active={active} />}
      renderSidebar={actions => <RemoteGuiSidebar state={chat.state} controller={chat.controller}
        actions={{ ...actions, newChat: project => { setSyncing(false); actions.newChat(project); },
          onClose: () => { setSyncing(false); actions.onClose(); } }}
        syncing={syncing} onOpenSync={() => setSyncing(true)}
        accountPicker={accountPicker} focusMode={props.focusMode} />} />
    </RemoteFileEnvironment>
    </TerminalWorkspaceProvider>
    </ConfigProvider>
  </section>;
}
