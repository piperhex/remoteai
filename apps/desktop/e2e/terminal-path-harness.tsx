import { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { DetailsWorkspace } from '../../../shared/conversation/DetailsWorkspace';
import { ChatDetailsWorkspace } from '../../../shared/remote-chat/views/ChatDetailsWorkspace';
import { ChatTerminalLayout } from '../../../shared/remote-chat/views/ChatTerminalLayout';
import { useTerminalPanel } from '../../../shared/terminal/views/useTerminalPanel';
import TerminalPanel from '../../../shared/terminal/views/TerminalPanel';
import { ChatTerminal } from '../../web/src/chat/ChatTerminal';
import { createGuiToolsClient } from '../../../shared/remote-chat/guiTools';
import { remoteTerminalApi } from '../../../shared/remote-chat/terminalApi';
import { terminalApi } from '../src/pages/codexGui/terminal/api';
import { fileApi } from '../../../shared/conversation/fileApi';
import { guiApi } from '../../../shared/conversation/api';
import { RemoteTerminals } from './terminal-host';
import { previewBrowserRequest, setPreviewFiles } from './browser-preview-fixture';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import type { TerminalEvent } from '../../../shared/terminal/types';
import '../src/styles.css';
import '../../../shared/remote-chat/views/chat.css';
import 'antd/dist/reset.css';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'local';
const dark = params.has('dark');
document.documentElement.dataset.theme = dark ? 'dark' : 'light';
document.body.style.minWidth = '0';
localStorage.setItem('codex-switch:global-font-size', params.get('font') ?? '14');
setGuiLanguage('zh');
const cwd = 'F:/projects/remoteai/apps/desktop/src-tauri/target/release/bundle/msi';
const names = ['Remote AI_2.4.5_x64_en-US.msi', 'LICENSE'];
setPreviewFiles({ [names[0]]: btoa('test MSI') });
const calls: object[] = [];
const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '');
const sessions = new Map<string, (event: TerminalEvent) => void>();
let next = 0;
terminalApi.open = async (path, _size, receive) => {
  const id = String(++next); sessions.set(id, receive);
  return { id, cwd: path, shell: 'PowerShell' };
};
terminalApi.write = async () => {};
terminalApi.resize = async () => {};
terminalApi.close = async id => { sessions.delete(id); };
const perform = fileApi.perform;
fileApi.perform = async (target, action) => {
  if (action.type !== 'metadata') return perform(target, action);
  calls.push({ mode, path: target.path, action: action.type });
  const path = normalize(target.path);
  if (path !== cwd && !names.some(name => path === `${cwd}/${name}`)) {
    throw new Error('Fixture path not found');
  }
  return { path, saved: false, metadata: { path, name: path.split('/').at(-1)!, directory: path === cwd, size: 10 } };
};
const request = async <T,>(input: object): Promise<T> => {
  const body = input as { operation: string; cwd?: string; directory?: string;
    target: Parameters<typeof fileApi.perform>[0]; action: Parameters<typeof fileApi.perform>[1] };
  if (body.operation.startsWith('guiTerminal')) return terminals.request(body, 'fixture') as Promise<T>;
  if (body.operation === 'guiFileAction') return fileApi.perform(body.target, body.action) as Promise<T>;
  if (body.operation === 'projectFiles') {
    calls.push({ mode, directory: body.directory ?? body.cwd });
    return { directory: cwd, parent: null, truncated: false,
      entries: names.map(name => ({ name, path: `${cwd}/${name}`, directory: false })) } as T;
  }
  return previewBrowserRequest<T>(body);
};
guiApi.request = request;
const terminals = new RemoteTerminals();
const client = createGuiToolsClient(request);
const emit = (event: TerminalEvent) => { for (const receive of sessions.values()) receive(event); };
Object.assign(window, { terminalPathHarness: { calls: () => calls, emit,
  output: (text: string) => emit({ type: 'output', data: [...new TextEncoder().encode(text)] }) } });

function Fixture() {
  const panel = useTerminalPanel(cwd);
  const remoteApi = useMemo(() => remoteTerminalApi(client.terminal), []);
  const Workspace = mode === 'web' ? ChatDetailsWorkspace : DetailsWorkspace;
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: [
    dark ? theme.darkAlgorithm : theme.defaultAlgorithm, ...(mode === 'web' ? [] : [theme.compactAlgorithm]),
  ] }}><div style={{ height: '100dvh', background: dark ? '#151515' : '#faf8f4', color: dark ? '#eee' : '#222' }}>
    <Workspace active selected="path-fixture" enabled><ChatTerminalLayout>
      <div style={{ padding: 24, flex: 1, minHeight: 0 }}><h3>终端路径定位 · {mode}</h3>
        <button onClick={panel.toggle}>打开终端</button><p>点击终端中的路径，在文件浏览中查看所在文件夹。</p></div>
      {mode === 'web' ? <ChatTerminal panel={panel} client={client.terminal} cwd={cwd} active connected hideTrigger />
        : panel.tabs.length > 0 && <TerminalPanel panel={panel} api={mode === 'local' ? terminalApi : remoteApi} active />}
    </ChatTerminalLayout></Workspace>
  </div></ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
