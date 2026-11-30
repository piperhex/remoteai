import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import TerminalPanel from '../../../shared/terminal/views/TerminalPanel';
import { useTerminalPanel } from '../../../shared/terminal/views/useTerminalPanel';
import { SshProjectBrowser } from '../../../shared/terminal/SshProjectBrowser';
import { setGuiLanguage, uiText } from '../../../shared/localization/uiText';
import { terminalApi } from '../src/pages/codexGui/terminal/api';
import { LocalProjectBrowser } from '../src/pages/codexGui/LocalProjectBrowser';
import { DetailsWorkspace } from '../../../shared/conversation/DetailsWorkspace';
import { guiApi } from '../../../shared/conversation/api';
import type { ProjectBrowserRequest } from '../../../shared/project-browser/protocol';
import { browserRequest, browserRoot } from './project-browser-fixture';

const params = new URLSearchParams(location.search);
const dark = params.has('dark');
setGuiLanguage('zh');
localStorage.setItem('codex-switch:global-font-size', params.get('font') || '14');
sessionStorage.setItem('codex-switch:hosted-web-api-key', 'hosted-terminal-smoke-test-key');
document.documentElement.dataset.theme = dark ? 'dark' : 'light';

function HostedTerminalFixture() {
  const panel = useTerminalPanel('');
  const [sshId, setSshId] = useState('');
  const openSsh = async () => {
    // This button is exercised only with the test's in-process SSH protocol fixture.
    const info = await terminalApi.ssh.open({ endpoint: { host: 'ssh.fixture.invalid', port: 22 },
      username: 'fixture', fingerprint: 'SHA256:fixture', size: { cols: 80, rows: 24 } }, '/srv/project');
    panel.adopt(info); setSshId(info.id);
  };
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: [
    dark ? theme.darkAlgorithm : theme.defaultAlgorithm, theme.compactAlgorithm,
  ] }}><main style={{ height: '100vh', display: 'flex', flexDirection: 'column',
    background: dark ? '#151515' : '#faf8f4', color: dark ? '#eee' : '#222', fontFamily: 'sans-serif' }}>
    <header style={{ display: 'flex', gap: 12, alignItems: 'center', padding: 16 }}>
      <strong>Remote AI · HTTP</strong>
      <button data-testid="open-terminal" onClick={panel.toggle}>{uiText('client.composer.openTerminal')}</button>
      <button data-testid="open-ssh" onClick={() => void openSsh()}>SSH</button>
    </header>
    <div style={{ flex: 1, minHeight: 0, padding: 16 }}>
      {sshId ? <SshProjectBrowser api={terminalApi.ssh} id={sshId} active /> :
        <textarea aria-label="fixture composer" placeholder="Remote AI" style={{ width: '100%', height: 90 }} />}
    </div>
    {panel.tabs.length > 0 && <TerminalPanel panel={panel} api={terminalApi} active />}
  </main></ConfigProvider></ApplicationTypography>;
}
function HostedProjectFixture() {
  guiApi.request = <T,>(request: object) => browserRequest<T>(request as ProjectBrowserRequest);
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: theme.compactAlgorithm }}>
    <div style={{ height: '100vh', background: '#faf8f4' }}>
      <DetailsWorkspace selected="fixture" active>
        <div style={{ flex: 1, padding: 20 }}><LocalProjectBrowser cwd={browserRoot} connected active /></div>
      </DetailsWorkspace>
    </div>
  </ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(params.has('project')
  ? <HostedProjectFixture /> : <HostedTerminalFixture />);
