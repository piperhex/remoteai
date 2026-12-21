import { uiText } from "../../../../../../shared/localization/uiText";
import { lazy, Suspense, useState, type ComponentProps } from 'react';
import type { GuiComputer } from '../../../../../../shared/conversation/remote/types';

const RemoteGuiWorkspace = lazy(() => import('./RemoteGuiWorkspace'));
type WorkspaceProps = Omit<ComponentProps<typeof RemoteGuiWorkspace>, 'device' | 'selected' | 'disconnect'>;

/** The parent keys this collection by cloud identity so logout releases every connection. */
export function RemoteGuiWorkspaces(props: WorkspaceProps & { current: GuiComputer | null; sshDevice?: GuiComputer }) {
  const [visited, setVisited] = useState<GuiComputer[]>([]);
  const { current, sshDevice, active, ...workspace } = props;
  const devices = [...visited];
  for (const host of [current, sshDevice]) {
    if (host && !devices.some(device => device.deviceId === host.deviceId)) devices.push(host);
  }
  if (devices.length !== visited.length) setVisited(devices);
  return devices.map(device => {
    const selected = device.deviceId === current?.deviceId;
    const disconnect = () => {
      if (selected) workspace.computers.choose(null);
      setVisited(items => items.filter(item => item.deviceId !== device.deviceId));
    };
    return <div key={device.deviceId} hidden={!selected} style={{ height: '100%' }}>
      <Suspense fallback={<p role="status">{uiText("client.workspaceActions.connectingToTheComputer")}</p>}>
        <RemoteGuiWorkspace {...workspace} acceptBrowserAnnotation={workspace.acceptBrowserAnnotation && selected}
          device={selected && current ? current : device} active={active && selected}
          selected={selected} disconnect={disconnect} />
      </Suspense>
    </div>;
  });
}
