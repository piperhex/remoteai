import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { createGuiToolsClient } from '../../../shared/remote-chat/guiTools';
import { useRemoteTerminalPanel } from '../../../shared/remote-chat/useRemoteTerminalPanel';
import { useRemoteTerminalLauncher } from '../../../shared/remote-chat/useRemoteTerminalLauncher';
import { ChatTerminalLayout } from '../../../shared/remote-chat/views/ChatTerminalLayout';
import { ChatTerminal } from '../../web/src/chat/ChatTerminal';
import { remoteTerminalApi } from '../../../shared/remote-chat/terminalApi';
import { invoke, isDesktopApp } from '../../../shared/platform/localBackend';
import { projectTerminals } from '../src/pages/codexGui/terminal/projectTerminals';
import TerminalPanel from '../../../shared/terminal/views/TerminalPanel';
import { setGuiLanguage, uiText } from '../../../shared/localization/uiText';

setGuiLanguage('zh');
const identity = { baseUrl: 'https://fixture.invalid', userId: 'terminal-test' };
const device = new URLSearchParams(location.search).get('device');
const owner = JSON.stringify(['wss://fixture.invalid/device-chat', JSON.stringify(identity.userId), device]);
const local = projectTerminals(identity);
const peer = createGuiToolsClient(<T,>(request: object) => isDesktopApp
  ? invoke<T>('agent_hub_peer_terminal', { owner, request })
  : invoke<T>('agent_hub_terminal', { identity, request })).terminal;
const api = remoteTerminalApi(peer);

function Viewer() {
  const [remote, setRemote] = useState(false);
  const here = useRemoteTerminalLauncher({ client: local.client, cwd: '', connected: isDesktopApp && !remote });
  const there = useRemoteTerminalPanel({ client: peer, cwd: '', connected: isDesktopApp && remote });
  const panel = remote ? there : here;
  return <main style={{ margin: 'auto', maxWidth: 1120, padding: 16 }}>
    <header style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
      <strong>AgentHub</strong>
      {isDesktopApp && <><Button onClick={() => setRemote(!remote)}>{remote ? '远程电脑' : '本机'}</Button>
        <Button onClick={panel.toggle}>{uiText('client.projectBrowser.terminal')}</Button></>}
    </header>
    {isDesktopApp ? <TerminalPanel key={remote ? 'peer' : 'local'} panel={panel} active api={remote ? api : local.api}
      notice={panel.error} /> : <ChatTerminalLayout>
      <ChatTerminal client={peer} cwd="" connected active deviceName="AgentHub" />
    </ChatTerminalLayout>}
  </main>;
}

createRoot(document.getElementById('root')!).render(<ApplicationTypography>
  <ConfigProvider theme={{ algorithm: isDesktopApp ? theme.compactAlgorithm : theme.defaultAlgorithm }}>
    <Viewer />
  </ConfigProvider>
</ApplicationTypography>);
