import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App, Button, ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { setInterfaceLanguage } from '../../../shared/localization/interfaceLanguage';
import { uiText } from '../../../shared/localization/uiText';
import { createGuiSettingsClient } from '../../../shared/remote-chat/guiSettings';
import { guiSettingsRequest } from '../src/remoteChat/guiSettings';
import { GuiAutoSwitchSettingsDialog } from '../src/pages/codexGui/GuiAutoSwitchSettingsDialog';
import { RemoteGuiSettingsDialog } from '../src/pages/codexGui/remote/RemoteGuiSettingsDialog';
import { GeneratedImages } from '../src/pages/codexGui/GeneratedImages';
import '../src/styles.css';

const params = new URLSearchParams(location.search);
const dark = params.has('dark');
const remote = params.has('remote');
const privacyMode = params.has('private');
document.documentElement.dataset.theme = dark ? 'dark' : 'light';
setInterfaceLanguage(params.get('language') ?? 'zh');
const client = createGuiSettingsClient(<T,>(body: object) => guiSettingsRequest(
  body as Record<string, unknown>) as Promise<T>);

function Harness() {
  const [open, setOpen] = useState(true);
  const props = { privacyMode, textOnly: params.has('textOnly'), onClose: () => setOpen(false) };
  return <ApplicationTypography>
    <ConfigProvider theme={{ algorithm: [dark ? theme.darkAlgorithm : theme.defaultAlgorithm, theme.compactAlgorithm],
      token: { colorPrimary: '#28837f', motion: false } }}>
      <App>
        <main style={{ padding: '3em' }}>
          <Button onClick={() => setOpen(true)}>{uiText('client.workspaceSettings.codexGuiSettings')}</Button>
          <GeneratedImages items={[
            { id: 'sample', type: 'imageGeneration', status: 'failed', imageFailure: 'limit' },
          ]} />
        </main>
        {open && (remote ? <RemoteGuiSettingsDialog client={client} {...props} />
          : <GuiAutoSwitchSettingsDialog accounts={[]} providers={[]} {...props} />)}
      </App>
    </ConfigProvider>
  </ApplicationTypography>;
}

createRoot(document.getElementById('root')!).render(<Harness />);
