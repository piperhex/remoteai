import { createRoot } from 'react-dom/client';
import { App, ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { setInterfaceLanguage } from '../../../shared/localization/interfaceLanguage';
import RemoteGuiWorkspace from '../src/pages/codexGui/remote/RemoteGuiWorkspace';
import 'antd/dist/reset.css';
import '../src/styles.css';

setInterfaceLanguage('zh');
const device = { deviceId: 'clipboard-pc', name: 'Office PC', platform: 'windows', online: true };
const noop = () => {};
createRoot(document.getElementById('root')!).render(
  <ConfigProvider theme={{ algorithm: [theme.defaultAlgorithm, theme.compactAlgorithm] }}><App>
    <ApplicationTypography><main style={{ height: '100vh' }}>
      <RemoteGuiWorkspace active identity={{ baseUrl: 'https://fixture.test', userId: 'owner' }}
        device={device} privacyMode={false} focusMode={{ focused: false, onToggleFocus: noop }}
        computers={{ current: device, devices: [device], authenticated: true, allowLocal: true,
          loading: false, error: '', refresh: noop, choose: noop, login: noop }} />
    </main></ApplicationTypography>
  </App></ConfigProvider>,
);
