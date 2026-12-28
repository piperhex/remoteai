import { useRetainedPhone } from '../../../../../shared/remote-chat/useChatTarget';
import { useDiscoveryRequests } from '../../../../../shared/chat/DiscoveryReferences';
import { guiApi } from '../../../../../shared/conversation/api';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { ChatConnections, useDeviceConnections, useDeviceConnection }
  from '../../../../../shared/remote-chat/deviceConnections';
import { hasLocalBackend } from "../../../../../shared/platform/localBackend";
import type { Account, Provider } from "../../types";
import type { SkillsMarketPageProps } from "../skillsMarket/types";
import { CodexGuiPage } from "../CodexGuiPage";
import { ProxyAccountPicker } from "./ProxyAccountPicker";
import { textOnlyChat } from "../../../../../shared/conversation/imageGeneration";
import { getGuiController } from "./session";
import { useGuiAccountSelection } from "./useGuiAccountSelection";
import type { useGuiComputers } from "./remote/useGuiComputers";
import { useGuiLayout } from "./useGuiLayout";
import { GuiHostPicker } from "../../../../../shared/conversation/GuiHostPicker";
import { RemoteGuiWorkspaces } from "./remote/RemoteGuiWorkspaces";
import type { ThreadNavigation } from "./useNotificationNavigation";
import { accountScopeOf } from '../../taskPet/targets';
import type { ReportSshHost } from '../../../../../shared/terminal/workspace/useSshHosts';
import type { ReportToolHost } from '../discovery/ToolHost';

function localChatIsTextOnly() {
  const { models, settings } = getGuiController().getSnapshot();
  return textOnlyChat(models, settings.model);
}

function LocalPhoneConnection({ phoneId, detachPhone }: { phoneId?: string; detachPhone: () => void }) {
  const controller = getGuiController();
  const connected = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot().connection === 'ready');
  useDeviceConnection({ phoneId, connected, detachPhone });
  return null;
}

export function GuiWorkspace(props: {
  acceptBrowserAnnotation?: boolean;
  acceptReference?: boolean;
  computers: ReturnType<typeof useGuiComputers>;
  onSshHost?: ReportSshHost;
  onToolHost?: ReportToolHost;
  toolDeviceId?: string;
  sshDeviceId?: string;
  active: boolean; accounts: Account[]; providers: Provider[]; privacyMode: boolean;
  loading: boolean; windowControls?: ReactNode;
  notificationTarget?: ThreadNavigation;
  plugins: Omit<SkillsMarketPageProps, "active">;
}) {
  const { computers } = props;
  useDiscoveryRequests(hasLocalBackend ? guiApi : undefined);
  const { choose } = computers;
  const localAgent = computers.localAgents?.current;
  const target = props.notificationTarget;
  const handledNotification = useRef<string>();
  useEffect(() => {
    if (!target || handledNotification.current === target.requestId) return;
    const destination = target.deviceId && computers.devices.find(device => device.deviceId === target.deviceId);
    if (target.deviceId && (!destination || !destination.online || !computers.identity
      || target.accountScope !== accountScopeOf(computers.identity))) return;
    handledNotification.current = target.requestId;
    if (destination && destination.deviceId === localAgent?.deviceId) return;
    choose(destination || null);
  }, [target, computers.devices, computers.identity, choose, localAgent?.deviceId]);
  // A local agent selection changes only Agent Hub. Other dashboard tools keep their own computer.
  const remote = hasLocalBackend ? computers.workspaceHost : null;
  const localActive = props.active && !remote;
  const scope = JSON.stringify([computers.identity?.baseUrl, computers.identity?.userId]);
  const links = useDeviceConnections(scope, computers.devices);
  const { phone, clearPhone } = useRetainedPhone(!remote, computers.phone);
  useLayoutEffect(() => {
    if (hasLocalBackend && !remote) getGuiController().setPhone(computers.phone);
  }, [remote, computers.phone]);
  const focusMode = useGuiLayout(props.active);
  const selection = useGuiAccountSelection({ ...props, active: localActive });
  return <ChatConnections.Provider value={links}>
    {hasLocalBackend && <LocalPhoneConnection phoneId={phone?.online ? phone.deviceId : undefined} detachPhone={() => {
      if (!remote) return choose(null);
      clearPhone();
      getGuiController().setPhone();
    }} />}
    <div hidden={Boolean(remote)} style={{ height: '100%' }}>
    <CodexGuiPage acceptBrowserAnnotation={props.acceptBrowserAnnotation && !remote} active={localActive}
    acceptReference={props.acceptReference && !remote}
    phone={phone} notificationTarget={target?.deviceId ? undefined : target}
    syncComputers={computers} accountRequired={selection.accountRequired}
    focusMode={focusMode} providers={selection.providers} aggregateApis={selection.aggregateApis ?? []}
    hostPicker={hasLocalBackend && <GuiHostPicker navigation={computers} active={localActive} />}
    windowControls={props.windowControls} plugins={props.plugins} accountPicker={
      <ProxyAccountPicker active={localActive} computers={hasLocalBackend ? computers : undefined}
        accounts={selection.accounts} providers={selection.providers} isTextOnlyChat={localChatIsTextOnly}
        aggregateApis={selection.aggregateApis ?? []} privacyMode={props.privacyMode}
        busy={false} loading={props.loading || selection.loading} selectionError={selection.error}
        onSwitchAccount={selection.switchAccount} onSwitchProvider={selection.switchProvider}
        onSwitchAggregate={selection.switchAggregate} />
    } /></div>
    {hasLocalBackend && computers.identity &&
      <RemoteGuiWorkspaces key={scope} acceptBrowserAnnotation={props.acceptBrowserAnnotation}
        acceptReference={props.acceptReference}
        active={props.active} current={remote} identity={computers.identity} computers={computers}
        taskRequest={target?.deviceId && target.accountScope === accountScopeOf(computers.identity) ? target : undefined}
        sshDevice={computers.devices.find(device => device.deviceId === props.sshDeviceId)} onSshHost={props.onSshHost}
        toolDeviceId={props.toolDeviceId} onToolHost={props.onToolHost}
        privacyMode={props.privacyMode} focusMode={focusMode} windowControls={props.windowControls} />
    }
  </ChatConnections.Provider>;
}
