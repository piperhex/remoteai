import { uiText } from "../../../../../../shared/localization/uiText";
import { lazy, Suspense, useState, type ComponentProps } from 'react';
import type { GuiComputer } from '../../../../../../shared/conversation/remote/types';

const RemoteGuiWorkspace = lazy(() => import('./RemoteGuiWorkspace'));
type WorkspaceProps = Omit<ComponentProps<typeof RemoteGuiWorkspace>, 'device' | 'selected' | 'disconnect'>;

/** The parent keys this collection by cloud identity so logout releases every connection. */
export function RemoteGuiWorkspaces(props: WorkspaceProps & {
  current: GuiComputer | null; sshDevice?: GuiComputer; toolDeviceId?: string;
}) {
  const [visited, setVisited] = useState<GuiComputer[]>([]);
  const { current, sshDevice, toolDeviceId, active, ...workspace } = props;
  // Command-backed views are temporary. Do not turn them into direct sessions after leaving Local.
  const here = workspace.computers.localDevice?.deviceId;
  const agent = workspace.computers.localAgents?.current;
  // The dashboard chooses the project computer for ports and the saved computer for Android display.
  const tools = workspace.computers.devices.find(device => device.deviceId === toolDeviceId);
  const devices = visited.filter(device => device.deviceId !== agent?.deviceId && device.deviceId !== here);
  for (const host of [current, sshDevice, tools]) {
    if (host && host.deviceId !== agent?.deviceId && host.deviceId !== here
      && !devices.some(device => device.deviceId === host.deviceId)) devices.push(host);
  }
  if (devices.length !== visited.length || devices.some((device, index) => device !== visited[index])) {
    setVisited(devices);
  }
  const temporary = agent ?? (current?.deviceId === here ? current : null);
  return (temporary ? [...devices, temporary] : devices).map(device => {
    const selected = device.deviceId === current?.deviceId;
    const localAgent = agent?.deviceId === device.deviceId;
    const disconnect = () => {
      if (selected) workspace.computers.choose(null);
      setVisited(items => items.filter(item => item.deviceId !== device.deviceId));
    };
    return <div key={JSON.stringify([device.deviceId, localAgent])} hidden={!selected} style={{ height: '100%' }}>
      <Suspense fallback={<p role="status">{uiText("client.workspaceActions.connectingToTheComputer")}</p>}>
        <RemoteGuiWorkspace {...workspace} acceptBrowserAnnotation={workspace.acceptBrowserAnnotation && selected}
          onToolHost={device.deviceId === tools?.deviceId ? workspace.onToolHost : undefined}
          computers={{ ...workspace.computers, current: selected ? current : device }}
          device={selected && current ? current : device} active={active && selected}
          selected={selected} localAgent={localAgent} disconnect={disconnect} />
      </Suspense>
    </div>;
  });
}
