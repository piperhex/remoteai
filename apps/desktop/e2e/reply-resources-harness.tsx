import { useContext, useEffect, useState, type ReactNode } from 'react';
import { localBrowserWorkbooks } from '../../../shared/workbooks/useBrowserWorkbooks';
import { WorkbooksPage } from '../../../shared/workbooks/WorkbooksPage';
import { RecentWorkbooksContext } from '../../../shared/workbooks/useWorkbookPreview';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { fromByteArray } from 'base64-js';
import { DetailsWorkspace } from '../../../shared/conversation/DetailsWorkspace';
import { DetailsContext } from '../../../shared/conversation/detailsContext';
import { ChatDetailsWorkspace } from '../../../shared/remote-chat/views/ChatDetailsWorkspace';
import { ChatRemoteFilePreview } from '../../../shared/remote-chat/views/ChatRemoteFilePreview';
import { RichText } from '../../../shared/conversation/RichText';
import { ChatMarkdown } from '../../../shared/remote-chat/views/ChatMarkdown';
import { FileEnvironmentContext, type FileEnvironment } from '../../../shared/conversation/fileEnvironment';
import { FileThreadContext, fileApi } from '../../../shared/conversation/fileApi';
import { filePreviewApi } from '../../../shared/file-preview/workspace/api';
import { BrowserClientContext } from '../../../shared/file-preview/workspace/browserClient';
import { ChatFileContext } from '../../../shared/remote-chat/views/ChatFileLink';
import { ChatImage, ChatImageContext } from '../../../shared/remote-chat/views/ChatImage';
import { guiApi } from '../../../shared/conversation/api';
import { ImageThreadContext } from '../../../shared/conversation/useImageSource';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { guiFontStyle, useGuiFontSize } from '../../../shared/appearance/fontSize';
import { conversation } from '../../../shared/conversation/events';
import type { Thread } from '../../../shared/conversation/types';
import styles from '../../../shared/conversation/styles.module.less';
import { ChatMessages } from '../../../shared/remote-chat/views/ChatMessages';
import { Messages } from '../src/pages/codexGui/Messages';
import { PdfDownloads } from '../../../shared/downloads/PdfDownloads';
import { downloadManager } from '../../../shared/downloads/manager';
import { verifiedDownloadContent } from '../../../shared/downloads/openDownload';
import { filePreviewKind } from '../../../shared/file-preview/kinds';
import { isPresentation } from '../../../shared/file-preview/office/format';
import type { FileClient } from '../../../shared/remote-chat/fileDownload';
import { readHtmlDocument } from '../../../shared/remote-chat/htmlDocument';
import type { PreviewLoadOptions } from '../../../shared/remote-chat/previewProgress';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import { useThemeMode } from '../src/hooks/useThemeMode';
import { DEFAULT_CHAT_POLICY, setChatPolicy, setChatConnectionMode } from '../../../shared/remote-chat/policy';
import 'antd/dist/reset.css';
import '../../../shared/remote-chat/views/chat.css';
import '../../../shared/remote-chat/views/messages.css';
import '../src/pages/codexGui/remote/remoteGui.less';

const params = new URLSearchParams(location.search);
if (params.has('mobile')) document.body.style.minWidth = '0';
const mode = params.get('mode') ?? 'local';
if (mode === 'web' && params.has('reply')) {
  await import('../../web/src/styles.css');
  const { setThemeMode } = await import('../../web/src/theme/preference');
  setThemeMode(params.has('dark') ? 'dark' : 'light');
} else await import('../src/styles.css');
setChatPolicy({ ...DEFAULT_CHAT_POLICY, filePreviewMaxMb: Number(params.get('pdfLimit') ?? 100) });
setChatConnectionMode(mode === 'local' ? 'direct' : 'relay');
Object.defineProperty(globalThis, 'isTauri', { value: mode === 'local', configurable: true });
localStorage.setItem('codex-switch:theme-mode', params.has('dark') ? 'dark' : 'light');
setGuiLanguage('zh');
Object.assign(window, { setPreviewLanguage: setGuiLanguage,
  savedPreviews: async () => Promise.all(downloadManager.snapshot().map(async task => ({
    name: task.name, data: fromByteArray(new Uint8Array(await (await verifiedDownloadContent(task)).arrayBuffer())),
  }))),
  setPdfPolicy: (limit: number) => setChatPolicy({ ...DEFAULT_CHAT_POLICY, filePreviewMaxMb: limit }) });
const names = ['page.html', 'image.svg', 'video.mp4', 'sound.wav', 'report.PDF', 'guide.md',
  'settings.json', 'archive.zip', 'setup.exe', '项目资源与动画素材归档-用于检查较长文件名称在窄窗口中的换行显示.zip'];
const address = (path: string) => new URL(`/resource/${path.split(/[\\/]/).at(-1)}`, location.href).href;
filePreviewApi.open = async target => {
  document.body.dataset.previewReads = String(Number(document.body.dataset.previewReads ?? 0) + 1);
  if (mode === 'lan') return null;
  if (params.has('previewUnavailable')) throw new Error('Preview tunnel unavailable');
  const response = await fetch(address(target.path));
  const kind = isPresentation(target.path) ? 'presentation' : filePreviewKind(target.path) ?? 'text';
  return { ...target, kind, name: target.path.split('/').at(-1)!, sessionId: crypto.randomUUID(),
    url: params.get('previewUrl') ?? response.url,
    size: params.has('previewSize') ? Number(params.get('previewSize')) : undefined,
    remote: mode !== 'local',
    text: kind === 'html' && params.has('largeHtml') ? null
      : ['html', 'markdown', 'text'].includes(kind) ? await response.text() : null };
};
filePreviewApi.close = async id => { document.body.dataset.closed = id; };
fileApi.applications = async () => [{ id: 'vscode', name: 'VS Code', kind: 'editor' }];
fileApi.perform = async (target, action) => {
  document.body.dataset.action = JSON.stringify({ target, action });
  if (params.has('pptAttachment') && action.type === 'metadata') {
    const content = await (await fetch(address(target.path))).blob();
    return { path: target.path, saved: false, metadata: {
      name: target.path.split('/').at(-1)!, path: target.path, directory: false, size: content.size,
    } };
  }
  return { path: target.path, saved: true };
};
const environment: FileEnvironment = { remote: true, previews: filePreviewApi, actions: fileApi,
  resolveWebsite: async () => { throw new Error('File resources must not resolve as remote websites'); },
  image: props => <ChatImage source={props.src} description={props.alt} /> };
const transfers = new Map<string, Uint8Array>();
document.body.dataset.transfers = '0';
const client: FileClient = {
  open: async (threadId, path) => {
    document.body.dataset.downloadRequest = JSON.stringify({ threadId, path });
    const response = await fetch(address(path));
    const bytes = new Uint8Array(await response.arrayBuffer());
    const id = crypto.randomUUID(); transfers.set(id, bytes);
    document.body.dataset.transfers = String(transfers.size);
    return { id, size: bytes.length, name: path.split('/').at(-1)!, mimeType: response.headers.get('Content-Type')! };
  },
  read: async ({ id, offset, length }) => ({ offset,
    data: fromByteArray(transfers.get(id)!.subarray(offset, offset + length)) }),
  close: async (_thread, id) => { transfers.delete(id); document.body.dataset.transfers = String(transfers.size); },
};
const load = async (_thread: string, path: string, options?: PreviewLoadOptions) => {
  document.body.dataset.textRead = path;
  if (params.has('largeHtml') && filePreviewKind(path) === 'html') return readHtmlDocument(client, _thread, path, options);
  if (filePreviewKind(path) === 'pdf') throw new Error('PDF must not use text preview');
  return { path, text: await (await fetch(address(path))).text() };
};
const browser = { native: false, request: async () => ({ tabs: [] }), subscribe: async () => () => {} };
const imageLoad = async (_thread: string, source: string, original = false): Promise<string> => {
  const response = await fetch('/image-preview.json', { method: 'POST',
    body: JSON.stringify({ source, original }) });
  return (await response.json()).url;
};
if (params.has('source')) guiApi.request = async <T,>(request: Parameters<typeof guiApi.request>[0]) => {
  if (request.operation !== 'imagePreview') throw new Error('Unexpected image fixture request');
  return { url: await imageLoad('resource-thread', request.source, request.variant === 'original') } as T;
};

function PdfEntries({ threadId }: { threadId: string }) {
  const details = useContext(DetailsContext);
  if (!details) return null;
  const target = { path: 'C:/project/report.PDF', threadId };
  return <div>
    <button onClick={() => { void details.openFile(target); }}>默认入口 PDF</button>
    <button onClick={() => { void details.openFile(target, { browser: false }); }}>备用文件入口 PDF</button>
    {details.openRemoteFile && <button onClick={() => { void details.openRemoteFile?.(target); }}>备用远程入口 PDF</button>}
  </div>;
}

function Workspace({ threadId, children }: { threadId: string; children: ReactNode }) {
  if (fixture && params.has('mobile')) return <fixture.PhoneWorkspace threadId={threadId}>
    {children}</fixture.PhoneWorkspace>;
  if (params.has('standalone')) return <DetailsWorkspace selected={threadId} active enabled={false}>
    {children}</DetailsWorkspace>;
  if (mode === 'local') return <DetailsWorkspace selected={threadId} active>{children}</DetailsWorkspace>;
  if (!params.has('legacy')) {
    return <ChatDetailsWorkspace selected={threadId} active enabled>{children}</ChatDetailsWorkspace>;
  }
  return <DetailsWorkspace selected={threadId} active
    renderRemoteFile={props => <ChatRemoteFilePreview {...props}
      context={{ client, threadId, ready: true, load }} />}>{children}</DetailsWorkspace>;
}

const fixture = params.has('presentation') ? await import('./presentation-project-fixture') : null;
const project = fixture?.presentationTools(mode);

function ReplyConversation({ threadId, text }: { threadId: string; text: string }) {
  const fontSize = useGuiFontSize();
  const thread: Thread = { id: threadId, cwd: project ? 'C:/project' : '', preview: '', updatedAt: 1,
    turns: [{ id: 'turn', status: 'completed', items: [
      { id: 'question', type: 'userMessage', content: [{ type: 'text',
        text: params.has('pptAttachment') ? '请更新去年整理的项目进度。\n文件：D:/attachments/legacy.ppt'
          : project ? '请把项目进度和交付清单整理成演示文稿。' : '请根据周报生成 12 月绩效表。' }] },
      { id: 'answer', type: 'agentMessage', phase: 'final_answer', text },
    ] }] };
  const host = mode === 'remote' ? 'chat-page gui-remote-workspace' : 'chat-page';
  return <main style={guiFontStyle(fontSize)}
    className={`${styles.page} ${styles.collapsed} ${mode === 'local' ? '' : host}`}>
    {mode === 'local' ? <div className={styles.workspace}>
      <Messages selected={threadId} value={conversation(thread)} />
    </div> : <div className="chat-conversation"><ChatMessages thread={thread} /></div>}
  </main>;
}

function Harness() {
  const { mode: appearance } = useThemeMode();
  const [library] = useState(() => localBrowserWorkbooks('preview', 'preview'));
  const [discover, setDiscover] = useState(location.hash === '#workbooks');
  useEffect(() => {
    const navigate = () => setDiscover(location.hash === '#workbooks');
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  const [threadId, setThread] = useState('resource-thread');
  const thumbnail = params.get('source') === 'file' ? 'C:/project/preview.png' : 'https://resource.test/thumbnail.png';
  const reply = params.get('reply');
  const text = params.has('code') ? '[usage.go](C:/project/usage.go#L4C3)'
    : params.has('image') ? `![回复图片](${thumbnail})`
    : names.map(name => `[${name}](C:/project/${name})`).join('\n\n');
  const content = reply ? <ReplyConversation threadId={threadId} text={reply} />
    : <main style={{ padding: 24, maxWidth: 520 }}><h2>项目资源</h2>
    <p>文件已准备好，点击即可查看。</p>
    {mode === 'local' ? <RichText text={text} /> : <ChatMarkdown text={text} desktop />}
    {params.has('pdfRouting') && <PdfEntries threadId={threadId} />}
    <button onClick={() => setThread('other-thread')}>切换会话</button></main>;
  const algorithm = appearance === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm;
  return <ApplicationTypography><ConfigProvider theme={{
    algorithm: mode === 'web' ? algorithm : [algorithm, theme.compactAlgorithm] }}>
    <BrowserClientContext.Provider value={browser}>
    <FileEnvironmentContext.Provider value={['remote', 'lan'].includes(mode) && !params.has('standalone') ? environment : null}>
    <FileThreadContext.Provider value={threadId}>
    <ChatFileContext.Provider value={{ client, threadId, ready: true, load,
      actions: mode === 'web' ? fileApi : undefined }}>
    <ImageThreadContext.Provider value={threadId}>
    <ChatImageContext.Provider value={params.has('source') ? { threadId, ready: true, load: imageLoad } : null}>
      <RecentWorkbooksContext.Provider value={library.recents}>
      <PdfDownloads owner="pdf-test">
        {discover && <div style={{ height: '100vh', display: 'flex' }}>
          <WorkbooksPage library={library} onBack={() => { location.hash = ''; }} />
        </div>}
        <div className={mode === 'web' && reply ? 'chat-page' : undefined}
          style={{ height: '100vh', display: discover ? 'none' : undefined }}>
          <Workspace threadId={threadId}>{project ? <div className="chat-conversation"
            style={{ height: '100%', background: 'var(--bg, var(--chat-background))' }}>
            <div style={{ flex: 1, minHeight: 0 }}>{content}</div>
            <div style={{ display: 'flex', alignItems: 'center', padding: 12 }}>{project}</div>
          </div> : content}</Workspace>
        </div>
      </PdfDownloads>
      </RecentWorkbooksContext.Provider>
    </ChatImageContext.Provider></ImageThreadContext.Provider>
    </ChatFileContext.Provider></FileThreadContext.Provider>
    </FileEnvironmentContext.Provider></BrowserClientContext.Provider>
  </ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
document.body.style.fontFamily = 'var(--app-font-family, system-ui, sans-serif)';
