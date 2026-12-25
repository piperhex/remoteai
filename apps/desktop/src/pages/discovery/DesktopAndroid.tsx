import AndroidWorkspace from '../../../../../shared/android-display/AndroidWorkspace';
import { androidClient, remoteAndroidSource } from '../../../../../shared/android-display/protocol';
import { invoke, isDesktopApp } from '../../../../../shared/platform/localBackend';
import { uiText } from '../../../../../shared/localization/uiText';
import { selectedHost, type ToolProps } from './ToolHost';

const local = androidClient(request => invoke('android_display', { request }), isDesktopApp
  ? async reader => new Uint8Array(await invoke<ArrayBuffer>('android_display_read', { reader })) : undefined);

export default function DesktopAndroid(props: ToolProps) {
  const { computers, onBack } = props;
  const { current, devices } = computers;
  const { scope, selected, connection } = selectedHost(props);
  const source = current ? remoteAndroidSource(selected, connection, connection?.android) : { client: local };
  const name = current ? selected?.name || current.name
    : computers.localName || uiText('client.composer.thisComputer');
  return <AndroidWorkspace key={scope} scope={scope} source={source} computers={devices} hostName={name}
    onBack={onBack} localSystem={computers.localSystem} refreshHosts={computers}
    chooseLocal={() => computers.choose(null)} chooseComputer={id => {
      const device = devices.find(item => item.deviceId === id);
      if (device) computers.choose(device);
    }} />;
}
