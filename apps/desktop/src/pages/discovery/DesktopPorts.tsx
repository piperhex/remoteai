import { PortManagerPage } from '../../../../../shared/port-manager/PortManagerPage';
import { remotePortSource, type PortClient } from '../../../../../shared/port-manager/protocol';
import { invoke } from '../../../../../shared/platform/localBackend';
import { uiText } from '../../../../../shared/localization/uiText';
import { selectedHost, type ToolProps } from './ToolHost';

const local: PortClient = {
  list: () => invoke('list_port_owners'),
  end: target => invoke('end_port_process', { target }),
};

export function DesktopPorts(props: ToolProps) {
  const { computers, onBack } = props;
  const { current, devices } = computers;
  const { scope, selected, connection } = selectedHost(props, current?.deviceId);
  const source = current ? remotePortSource(selected, connection, connection?.ports) : { client: local };
  const deviceName = current ? selected?.name || current.name
    : computers.localName || uiText('client.composer.thisComputer');
  return <PortManagerPage key={scope} source={source} devices={devices} onBack={onBack} deviceName={deviceName}
    localSystem={computers.localSystem} deviceRefresh={computers} chooseLocal={() => computers.choose(null)}
    chooseDevice={id => {
      const device = devices.find(item => item.deviceId === id);
      if (device) computers.choose(device);
    }} />;
}
