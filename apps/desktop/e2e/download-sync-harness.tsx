import '../src/downloads/installNativeDownloads';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { DownloadWorkspace } from '../../../shared/downloads/desktop/DownloadWorkspace';
import { useDownloadTasks } from '../../../shared/downloads/useDownloadTasks';
import { downloadManager } from '../../../shared/downloads/manager';
import { registerManagedDownloads } from '../../../shared/downloads/managedTasks';
import { useDownloadSynchronization } from '../src/downloads/useDownloadSynchronization';
import { openDesktopDownload } from '../src/downloads/openDownload';
import type { DownloadTask, DownloadConnection } from '../../../shared/downloads/types';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import { setChatConnectionMode } from '../../../shared/remote-chat/policy';
import { randomUUID } from '../../../shared/crypto/randomUUID';
import { storeChunk as storeLegacyChunk } from '../../../shared/downloads/browserStorage';
import 'antd/dist/reset.css';
import '../src/styles.css';
import '../../../shared/downloads/styles.css';

const owner = 'desktop-local';
setGuiLanguage('zh'); setChatConnectionMode('direct');
const source = { owner, deviceId: 'fixture', deviceName: '局域网主机', scope: 'computer' as const, path: '共享文件.bin' };
let delay = 60;
const client: DownloadConnection['client'] = {
  open: async options => ({ id: randomUUID(), name: options.path, size: 1024 * 1024,
    revision: 'fixture-v1', mimeType: 'application/octet-stream' }),
  read: async ({ offset, length }) => {
    await new Promise(resolve => setTimeout(resolve, delay)); return { offset, data: btoa('A'.repeat(length)) };
  }, close: async () => {}, browse: async () => ({ entries: [], directory: '', truncated: false }),
};
downloadManager.register({ owner, deviceId: source.deviceId, deviceName: source.deviceName,
  ready: true, mode: 'direct', client, files: {} as DownloadConnection['files'] });
registerManagedDownloads({ matches: task => !!task.sync, connected: () => true,
  run: async ({ task }) => ({ ...task, status: 'completed', received: task.size,
    sync: { ...task.sync!, result: { completedCount: 3, skippedCount: 0 } } }) });
const task = (name: string): DownloadTask => ({ id: randomUUID(), source, name,
  createdAt: Date.now(), size: 0, received: 0, status: 'completed', message: '' });
const fixture = {
  tasks: downloadManager.snapshot,
  add: (name: string, slow = false) => { delay = slow ? 1500 : 60; return downloadManager.enqueue({ ...source, path: name }); },
  pause: (id: string) => downloadManager.pause(id), resume: (id: string) => downloadManager.resume(id),
  remove: (id: string) => downloadManager.remove(id), refresh: downloadManager.refresh,
  save: (id: string) => downloadManager.save(id),
  queued: () => downloadManager.enqueue({ ...source, deviceId: 'offline', path: '排队下载.bin' }),
  seedLegacy: async () => {
    const record = { ...task('历史下载.txt'), size: 6, received: 6, status: 'ready' as const };
    await storeLegacyChunk(record, 0, new Blob(['legacy'])); return record.id;
  },
  addKinds: async () => {
    await downloadManager.updateBrowser({ ...task('网站下载.zip'), browser: {
      id: randomUUID(), awaitingConfirmation: false, canResume: false } });
    await downloadManager.enqueueManaged({ ...task('会话同步.zip'), status: 'queued', sync: {
      sourceHost: 'local', destinationHost: 'local', destinationBundle: { id: 'fixture', size: 0,
        originalSize: 0, sha256: '', sessionIds: [] }, plan: { count: 3, duplicateIds: [] },
      overwriteIds: [], provider: 'codex-switch-gui' } });
  },
};
declare global { interface Window { downloadSyncFixture: typeof fixture } }
window.downloadSyncFixture = fixture;

function App() {
  useDownloadSynchronization();
  const downloads = useDownloadTasks(owner, { confirmRemove: async () => true, openDownload: openDesktopDownload });
  return <ConfigProvider theme={{ algorithm: theme.compactAlgorithm }}>
    <main style={{ padding: 24 }}><DownloadWorkspace {...downloads} owner={owner} busy={!!downloads.busy}
      allowReveal={false} /></main>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<App />);
