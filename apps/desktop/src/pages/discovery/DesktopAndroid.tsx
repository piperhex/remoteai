import AndroidWorkspace from '../../../../../shared/android-display/AndroidWorkspace';
import { androidClient, remoteAndroidSource } from '../../../../../shared/android-display/protocol';
import { invoke, isDesktopApp } from '../../../../../shared/platform/localBackend';
import { uiText } from '../../../../../shared/localization/uiText';
import { selectedHost, type ToolProps } from './ToolHost';
import { androidWindows, nativeReader } from './androidWindows';

const local = androidClient(request => invoke('android_display', { request }), isDesktopApp ? nativeReader : undefined);

export default function DesktopAndroid(props: ToolProps & { onActivate: () => void }) {
  const { computers, onBack } = props;
  const { current, devices } = computers;
  const { scope, selected, connection } = selectedHost(props);
  const group = current ? scope : 'local';
  const source = current ? remoteAndroidSource(selected, connection, connection?.android) : { client: local };
  const name = current ? selected?.name || current.name
    : computers.localName || uiText('client.composer.thisComputer');
  const openMain = () => {
    computers.choose(current ?? null);
    props.onActivate();
  };
  return <AndroidWorkspace key={scope} scope={scope} source={source} computers={devices} hostName={name}
    hostId={current?.deviceId}
    windows={{ group, driver: () => androidWindows.driver(group, openMain), openMain }}
    onBack={onBack} localSystem={computers.localSystem} refreshHosts={computers}
    chooseLocal={() => computers.choose(null)} chooseComputer={id => {
      const device = devices.find(item => item.deviceId === id);
      if (device) computers.choose(device);
    }} />;
}
