import AndroidWorkspace from '../../../../../shared/android-display/AndroidWorkspace';
import type { useAndroidHost } from '../../../../../shared/android-display/useAndroidHost';
import { androidClient, remoteAndroidSource } from '../../../../../shared/android-display/protocol';
import { invoke, isDesktopApp } from '../../../../../shared/platform/localBackend';
import { uiText } from '../../../../../shared/localization/uiText';
import { selectedHost, type ToolProps } from './ToolHost';
import { androidWindows, nativeReader } from './androidWindows';
import { watchLocalGuiTool } from '../../api/guiToolUpdates';

const local = androidClient(request => invoke('android_display', { request }), isDesktopApp ? nativeReader : undefined,
  watchLocalGuiTool);

export default function DesktopAndroid(props: ToolProps & {
  selection: ReturnType<typeof useAndroidHost>; onActivate: () => void;
}) {
  const { computers, onBack, selection } = props;
  const { hostId, chooseLocal, chooseComputer } = selection;
  const { scope, selected, connection } = selectedHost(props, hostId);
  const group = hostId ? scope : 'local';
  const source = hostId ? remoteAndroidSource(selected, connection, connection?.android) : { client: local };
  const name = hostId ? selected?.name : computers.localName || uiText('client.composer.thisComputer');
  const openMain = () => {
    selection.restore();
    props.onActivate();
  };
  return <AndroidWorkspace key={scope} scope={scope} source={source} computers={computers.devices} hostName={name}
    hostId={hostId}
    windows={{ group, driver: () => androidWindows.driver(group, openMain), openMain }}
    onBack={onBack} localSystem={computers.localSystem} refreshHosts={computers}
    chooseLocal={chooseLocal} chooseComputer={chooseComputer} />;
}
