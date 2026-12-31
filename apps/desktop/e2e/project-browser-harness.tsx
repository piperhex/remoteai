import { TerminalLaunchContext } from '../../../shared/terminal/TerminalLaunchContext';
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { DetailsWorkspace } from '../../../shared/conversation/DetailsWorkspace';
import { LocalProjectBrowser } from '../src/pages/codexGui/LocalProjectBrowser';
import { ProjectBrowserButton } from '../../../shared/project-browser/views/ProjectBrowserButton';
import { ChatTools } from '../../web/src/chat/ChatTools';
import { FilesPage } from '../../web/src/discovery/FilesPage';
import { createGuiToolsClient } from '../../../shared/remote-chat/guiTools';
import type { ProjectBrowserRequest } from '../../../shared/project-browser/protocol';
import { guiApi } from '../../../shared/conversation/api';
import { displayText } from '../../../shared/localization/uiText';
import { applyThemeMode } from '../src/utils/themeMode';
import { browserRoot, savedFiles, causeConflict, seedLargeDirectory, seedNpmScripts,
  seedLargeText } from './project-browser-fixture';
import { ProjectBrowser } from '../../../shared/project-browser/ProjectBrowser';
import type { BrowserHost } from '../../../shared/project-browser/entryActions';
import { ChatFileReferencesProvider, useComposerFileReferences } from '../../../shared/chat/ChatFileReferences';
import type { ReplyQuote } from '../../../shared/conversation/replyQuotes';
import { ChatDetailsWorkspace } from '../../../shared/remote-chat/views/ChatDetailsWorkspace';
import '../src/styles.css';
import 'antd/dist/reset.css';
import { previewBrowserRequest, setPreviewFiles, previewReads } from './browser-preview-fixture';
import { explorerRequest } from './project-explorer-fixture';
import { cmapPdf } from './cmap-pdf-fixture';
import { DEFAULT_CHAT_POLICY, setChatPolicy, setChatConnectionMode } from '../../../shared/remote-chat/policy';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { DEFAULT_THEME_COLOR } from '../../../shared/appearance/themeColor';

const params = new URLSearchParams(location.search);
const dark = params.has('dark');
const mode = params.get('mode') ?? 'local';
setChatPolicy({ ...DEFAULT_CHAT_POLICY, filePreviewMaxMb: Number(params.get('pdfLimit') ?? 100) });
setChatConnectionMode(mode === 'local' ? 'direct' : 'relay');
if (params.has('cmapPdf')) setPreviewFiles({ 'cmap.pdf': btoa(String.fromCharCode(...cmapPdf())) });
if (params.has('largeDirectory')) seedLargeDirectory(10_001);
if (params.has('largeText')) seedLargeText(params.has('atThreshold'));
function fixtureRequest<T>(request: object): Promise<T> {
  if ('operation' in request && request.operation === 'projectDirectories') return explorerRequest<T>(request);
  const operation = (request as ProjectBrowserRequest).operation;
  if (params.has('treeService') && (operation === 'projectFiles' || operation === 'projectEntryAction')) {
    const tree = window as unknown as { projectTreeService: (request: object) => Promise<{ data: T; error?: string }> };
    return tree.projectTreeService(request).then(({ data, error }) => {
      if (error) throw new Error(error);
      return data;
    });
  }
  if (params.has('fileSearchService') && operation === 'projectFiles' && 'query' in request) {
    return (window as unknown as { projectFileSearchService: (request: object) => Promise<T> })
      .projectFileSearchService(request);
  }
  if (params.has('editorService') && ['projectFileRead', 'projectFileWrite'].includes(operation)) {
    return (window as unknown as { projectEditorService: (request: object) => Promise<T> }).projectEditorService(request);
  }
  return previewBrowserRequest<T>(request as ProjectBrowserRequest);
}
const client = createGuiToolsClient(fixtureRequest);
guiApi.request = fixtureRequest;
Object.assign(window, { savedFiles, causeConflict, setPreviewFiles, previewReads, seedNpmScripts });
const browserActions: { path: string; action: string }[] = [];
const fixtureHost: BrowserHost = {
  copyPath: async path => { browserActions.push({ path, action: 'copyPath' }); },
  open: async entry => { browserActions.push({ path: entry.path, action: 'explorer' }); },
  openTerminal: entry => { browserActions.push({ path: entry.path, action: 'terminal' }); },
};
Object.assign(window, { browserActions });
applyThemeMode(dark ? 'dark' : 'light');
document.body.style.minWidth = '0';
localStorage.setItem('codex-switch:language', 'zh');
localStorage.setItem('codex-switch:gui-details-width', '960');

function QuoteComposer() {
  const [quotes, setQuotes] = useState<ReplyQuote[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  useComposerFileReferences({ scope: 'fixture', enabled: true, add: () => true,
    addQuote: quote => { setQuotes(current => [...current, quote]); return true; },
    focus: () => input.current?.focus() });
  return <div>{quotes.map((quote, index) => <pre data-testid="quote" key={index}>{quote.text}</pre>)}
    <textarea ref={input} aria-label="聊天输入框" defaultValue="原有草稿" /></div>;
}

function App() {
  const [isDark, setDark] = useState(dark);
  const [connected, setConnected] = useState(true);
  const [project, setProject] = useState(params.get('cwd') ?? browserRoot);
  const Workspace = mode === 'web' || mode === 'mobile' ? ChatDetailsWorkspace : DetailsWorkspace;
  if (mode === 'mobileFiles') return <ApplicationTypography><ConfigProvider theme={{
    token: { colorPrimary: DEFAULT_THEME_COLOR }, algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
  }}><div style={{ height: '100dvh' }}>
    <FilesPage ready client={client.projectBrowser} devices={[]} chooseDevice={() => {}}
      onBack={() => {}} onReferenced={() => {}} load={async directory => directory
        ? client.projectBrowser.list(browserRoot) : { directory: '', parent: null, truncated: false,
          entries: [{ name: 'project', path: browserRoot, directory: true }] }} />
  </div></ConfigProvider></ApplicationTypography>;
  if (mode === 'standalone') return <div style={{ height: '100dvh' }}>
    <ProjectBrowser client={client.projectBrowser} cwd={project} connected={connected} t={displayText}
      host={fixtureHost} onClose={() => {}} preferences={{ delay: 0, change: () => {} }} />
  </div>;
  // Chat refreshes can replace a host callback while the document stays open.
  const launchTerminal = params.has('refreshHost')
    ? (path: string) => { browserActions.push({ path, action: 'terminal' }); } : undefined;
  return <TerminalLaunchContext.Provider value={launchTerminal}><ApplicationTypography><ConfigProvider theme={{ token: { colorPrimary: DEFAULT_THEME_COLOR }, algorithm: [
    isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    ...(mode === 'web' || mode === 'mobile' ? [] : [theme.compactAlgorithm]),
  ] }}>
    <div style={{ height: '100dvh', background: isDark ? '#121614' : '#f5f8f6' }}>
      <ChatFileReferencesProvider><Workspace selected={null} active enabled>
        <QuoteComposer />
        <div style={{ padding: 16, display: 'flex', alignItems: 'center', gap: 16 }}>
          <span>聊天</span>
          {mode === 'local' && <LocalProjectBrowser cwd={project} active connected={connected} />}
          {(mode === 'remote' || mode === 'web' && !params.has('webTools')) && <ProjectBrowserButton client={client.projectBrowser}
            cwd={params.get('cwd') ?? 'D:/remote'}
            active connected={connected} desktopStyle={mode === 'remote'} />}
          {(mode === 'mobile' || params.has('webTools')) &&
            <ChatTools client={client} cwd={browserRoot} active connected={connected} />}
          <button type="button" onClick={() => setConnected(value => !value)}>切换连接</button>
          <button type="button" onClick={() => {
            applyThemeMode(isDark ? 'light' : 'dark'); setDark(!isDark);
          }}>切换主题</button>
          <button type="button" onClick={() => setProject(value => value === browserRoot ? 'C:/other' : browserRoot)}>
            切换项目</button>
        </div>
      </Workspace></ChatFileReferencesProvider>
    </div>
  </ConfigProvider></ApplicationTypography></TerminalLaunchContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<App />);
