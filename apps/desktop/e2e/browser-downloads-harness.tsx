import '../src/downloads/installNativeDownloads';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, ConfigProvider, theme } from 'antd';
import { BrowserPage } from '../../../shared/browser/BrowserPage';
import { BrowserNavigationProvider } from '../../../shared/browser/BrowserNavigationProvider';
import { BrowserPdfPreviews } from '../src/downloads/BrowserPdfPreviews';
import { openDesktopDownload, revealDesktopDownload } from '../src/downloads/openDownload';
import { BookmarkProvider } from '../../../shared/browser/bookmarks/context';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { setGuiLanguage, uiText } from '../../../shared/localization/uiText';
import { DownloadWorkspace } from '../../../shared/downloads/desktop/DownloadWorkspace';
import { useDownloadTasks } from '../../../shared/downloads/useDownloadTasks';
import { useBrowserDownloads } from '../src/downloads/useBrowserDownloads';
import { LOCAL_DOWNLOAD_OWNER } from '../src/downloads/localGitDownloads';
import { DownloadNavigationIcon } from '../src/downloads/DownloadNavigationIcon';
import { DownloadManagerPage } from '../../web/src/downloads/DownloadManagerPage';
import { downloadManager } from '../../../shared/downloads/manager';
import { fromByteArray, toByteArray } from 'base64-js';
import { verifiedDownloadContent } from '../../../shared/downloads/openDownload';
import '../../../shared/downloads/styles.css';
import { setThemeMode } from '../../web/src/theme/preference';
import 'antd/dist/reset.css';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'local';
const dark = params.has('dark');
const mobile = mode === 'web' && window.innerWidth <= 860;

setGuiLanguage('zh');
localStorage.setItem('codex-switch:global-font-size', params.get('font') ?? '14');
if (mode === 'web') setThemeMode(dark ? 'dark' : 'light');
else document.documentElement.dataset.theme = dark ? 'dark' : 'light';
const browserFiles = {
  list: () => downloadManager.snapshot().map(task => ({ id: task.id, name: task.name, size: task.size })),
  seedCheckpoint: async (name: string, completed: boolean) => {
    const id = crypto.randomUUID();
    const createdAt = new Date(2026, 11, 25, 16, 32, 51).getTime();
    await downloadManager.updateBrowser({
      id: `browser-${id}`, name, createdAt, completedAt: completed ? createdAt + 1000 : undefined,
      received: completed ? 45828 : 16384, size: 45828, status: completed ? 'completed' : 'downloading', message: '',
      source: { owner: LOCAL_DOWNLOAD_OWNER, deviceId: 'local', deviceName: 'https://example.org',
        scope: 'computer', path: name },
      browser: { id, awaitingConfirmation: false, canResume: false, sequence: 1 },
    });
  },
  read: async (id: string) => {
    const file = await verifiedDownloadContent(downloadManager.snapshot().find(task => task.id === id)!);
    return fromByteArray(new Uint8Array(await file.arrayBuffer()));
  },
  add: async (name: string, data: string, type: string) => {
    const remote = mode === 'remote';
    return downloadManager.addExport({ owner: LOCAL_DOWNLOAD_OWNER, deviceId: remote ? 'office' : 'local',
      deviceName: remote ? '办公电脑' : '此电脑', scope: 'computer', path: name },
    new Blob([toByteArray(data)], { type }));
  },
};
declare global { interface Window {
  clearBrowserDownloadFixture: () => Promise<void>; browserFiles: typeof browserFiles;
} }
window.browserFiles = browserFiles;
window.clearBrowserDownloadFixture = async () => {
  await downloadManager.initialize();
  for (const task of downloadManager.snapshot()) await downloadManager.remove(task.id);
};

function Harness() {
  const downloadMessages = useBrowserDownloads();
  const [downloads, setDownloads] = useState(params.has('downloads'));
  const { tasks, busy, error, run, removeTasks } = useDownloadTasks(LOCAL_DOWNLOAD_OWNER,
    { confirmRemove: async () => true, openDownload: openDesktopDownload, revealDownload: revealDesktopDownload });
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: [dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    ...(mode === 'web' ? [] : [theme.compactAlgorithm])] }}>
    <BookmarkProvider scope={`browser-downloads-${mode}`}>
      <BrowserNavigationProvider downloadOwner={LOCAL_DOWNLOAD_OWNER} onOpen={() => setDownloads(false)}>
      <BrowserPdfPreviews />
      {downloadMessages}
      <div style={{ height: '100vh', display: 'flex', flexDirection: mobile ? 'column' : 'row',
        background: dark ? '#151b25' : '#f4f7fa',
        color: dark ? '#e5e9f0' : '#182230' }}>
        <aside style={mobile ? { display: 'flex', order: 1, padding: 8 } : { width: 170, padding: 16, flexShrink: 0 }}>
          {!mobile && <><h3>Remote AI</h3><p>{mode}</p></>}
          <Button block type={downloads ? 'text' : 'default'} onClick={() => setDownloads(false)}>
            浏览器</Button>
          <Button block type={downloads ? 'default' : 'text'} aria-label="下载管理" onClick={() => setDownloads(true)}>
            <DownloadNavigationIcon owner={LOCAL_DOWNLOAD_OWNER} />下载管理</Button>
        </aside>
        <main style={{ flex: 1, minWidth: 0, minHeight: 0, height: '100%', overflow: 'auto' }}>
          <div style={{ height: downloads ? 0 : '100%', overflow: 'hidden' }}>
            <BrowserPage language="zh" active={!downloads} onClose={() => {}} /></div>
          {downloads && (mode === 'web'
            ? <DownloadManagerPage owner={LOCAL_DOWNLOAD_OWNER} onBack={() => setDownloads(false)} />
            : <DownloadWorkspace tasks={tasks} owner={LOCAL_DOWNLOAD_OWNER} busy={!!busy} error={error}
              externalOpenLabel={uiText('client.filePreview.openInExternalApp')}
              run={run} removeTasks={removeTasks} allowReveal />)}
        </main>
      </div>
      </BrowserNavigationProvider>
    </BookmarkProvider>
  </ConfigProvider></ApplicationTypography>;
}
const styles = mode === 'web' ? import('../../web/src/styles.css') : import('../src/styles.css');
void styles.then(() => createRoot(document.getElementById('root')!).render(<Harness />));
