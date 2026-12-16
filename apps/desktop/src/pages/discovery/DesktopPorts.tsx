import { PortManagerPage } from '../../../../../shared/port-manager/PortManagerPage';
import { remotePortSource, type PortClient } from '../../../../../shared/port-manager/protocol';
import type { ChatState } from '../../../../../shared/remote-chat/client/types';
import { invoke } from '../../../../../shared/platform/localBackend';
import { uiText } from '../../../../../shared/localization/uiText';
import type { useGuiComputers } from '../codexGui/remote/useGuiComputers';

const local: PortClient = {
  list: () => invoke('list_port_owners'),
  end: target => invoke('end_port_process', { target }),
};

export interface RemotePortHost extends Pick<ChatState, 'ready' | 'portManagerSupported' | 'connectionIssue'> {
  scope: string;
  client: PortClient;
}

export type ReportPortHost = (host?: RemotePortHost) => void;

export function DesktopPorts({ computers, host, onBack }: {
  computers: ReturnType<typeof useGuiComputers>;
  host?: RemotePortHost;
  onBack: () => void;
}) {
  const { identity, current, devices } = computers;
  const scope = JSON.stringify([identity?.baseUrl, identity?.userId, current?.deviceId]);
  const selected = devices.find(device => device.deviceId === current?.deviceId);
  const connection = host?.scope === scope ? host : undefined;
  const source = current ? remotePortSource(selected, connection, connection?.client) : { client: local };
  const deviceName = current ? selected?.name || current.name
    : computers.localName || uiText('client.composer.thisComputer');
  return <PortManagerPage key={scope} source={source} devices={devices} onBack={onBack} deviceName={deviceName}
    localSystem={computers.localSystem} deviceRefresh={computers} chooseLocal={() => computers.choose(null)}
    chooseDevice={id => {
      const device = devices.find(item => item.deviceId === id);
      if (device) computers.choose(device);
    }} />;
}
