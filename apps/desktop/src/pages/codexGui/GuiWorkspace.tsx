import { useEffect, useRef, type ReactNode } from "react";
import { hasLocalBackend } from "../../../../../shared/platform/localBackend";
import type { Account, Provider } from "../../types";
import type { SkillsMarketPageProps } from "../skillsMarket/types";
import { CodexGuiPage } from "../CodexGuiPage";
import { ProxyAccountPicker } from "./ProxyAccountPicker";
import { useGuiAccountSelection } from "./useGuiAccountSelection";
import type { useGuiComputers } from "./remote/useGuiComputers";
import { useGuiLayout } from "./useGuiLayout";
import { GuiHostPicker } from "../../../../../shared/conversation/GuiHostPicker";
import { RemoteGuiWorkspaces } from "./remote/RemoteGuiWorkspaces";
import type { ThreadNavigation } from "./useNotificationNavigation";
import type { ReportSshHost } from '../../../../../shared/terminal/workspace/useSshHosts';

export function GuiWorkspace(props: {
  acceptBrowserAnnotation?: boolean;
  computers: ReturnType<typeof useGuiComputers>;
  onSshHost?: ReportSshHost;
  sshDeviceId?: string;
  active: boolean; accounts: Account[]; providers: Provider[]; privacyMode: boolean;
  loading: boolean; windowControls?: ReactNode;
  notificationTarget?: ThreadNavigation;
  plugins: Omit<SkillsMarketPageProps, "active">;
}) {
  const { computers } = props;
  const { choose } = computers;
  const notificationRequest = props.notificationTarget?.requestId;
  const handledNotification = useRef<string>();
  useEffect(() => {
    if (!notificationRequest || handledNotification.current === notificationRequest) return;
    handledNotification.current = notificationRequest;
    choose(null);
  }, [notificationRequest, choose]);
  const remote = hasLocalBackend ? computers.current : null;
  const localActive = props.active && !remote;
  const focusMode = useGuiLayout(props.active);
  const selection = useGuiAccountSelection({ ...props, active: localActive });
  return <><div hidden={Boolean(remote)} style={{ height: '100%' }}>
    <CodexGuiPage acceptBrowserAnnotation={props.acceptBrowserAnnotation && !remote} active={localActive} notificationTarget={props.notificationTarget}
    syncComputers={computers} accountRequired={selection.accountRequired}
    focusMode={focusMode} providers={selection.providers} aggregateApis={selection.aggregateApis ?? []}
    hostPicker={hasLocalBackend && <GuiHostPicker navigation={computers} active={localActive} />}
    windowControls={props.windowControls} plugins={props.plugins} accountPicker={
      <ProxyAccountPicker active={localActive} computers={hasLocalBackend ? computers : undefined}
        accounts={selection.accounts} providers={selection.providers}
        aggregateApis={selection.aggregateApis ?? []} privacyMode={props.privacyMode}
        busy={false} loading={props.loading || selection.loading} selectionError={selection.error}
        onSwitchAccount={selection.switchAccount} onSwitchProvider={selection.switchProvider}
        onSwitchAggregate={selection.switchAggregate} />
    } /></div>
    {hasLocalBackend && computers.identity &&
      <RemoteGuiWorkspaces key={JSON.stringify([computers.identity.baseUrl, computers.identity.userId])}
        acceptBrowserAnnotation={props.acceptBrowserAnnotation} active={props.active} current={remote} identity={computers.identity} computers={computers}
        sshDevice={computers.devices.find(device => device.deviceId === props.sshDeviceId)} onSshHost={props.onSshHost}
        privacyMode={props.privacyMode} focusMode={focusMode} windowControls={props.windowControls} />
    }
  </>;
}
