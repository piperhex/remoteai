import '../../src/downloads/installNativeDownloads';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { ConfigProvider, theme } from 'antd';
import { DownloadWorkspace } from '../../../../shared/downloads/desktop/DownloadWorkspace';
import { ApplicationTypography } from '../../../../shared/appearance/ApplicationTypography';
import { setGuiLanguage } from '../../../../shared/localization/uiText';
import { downloadBackend } from '../../../../shared/downloads/backend';
import * as legacy from '../../../../shared/downloads/browserStorage';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { openDesktopDownload, revealDesktopDownload } from '../../src/downloads/openDownload';
import { fixtureBulkClient } from '../../../web/e2e/bulk-download-fixture';
import '../../../../shared/downloads/styles.css';
import '../../src/styles.css';
import 'antd/dist/reset.css';

setGuiLanguage('zh');
const MIB = 1024 * 1024;
const root = createRoot(document.getElementById('root')!);
let task: DownloadTask;
const render = () => root.render(<Harness key={task.id} />);
function newTask(mode: 'local' | 'remote', size: number): DownloadTask {
  return { id: crypto.randomUUID(), name: 'download-performance.bin', size, received: 0,
    status: 'queued', createdAt: Date.now(), message: '',
    source: { owner: mode, deviceId: mode, deviceName: mode === 'local' ? 'This computer' : 'Office PC',
      path: 'C:/fixture/download-performance.bin', scope: 'computer' } };
}
async function seed(mode: 'local' | 'remote', mib = 192) {
  task = newTask(mode, mib * MIB);
  const backend = downloadBackend()!;
  await backend.store(task);
  const source = fixtureBulkClient({ size: task.size, revision: 'first', delay: 0, corrupt: false,
    offsets: [], bulk: true, recordBytes: 0, wireBytes: 0, cipherFailure: false });
  const start = performance.now();
  await backend.transfer({ task, mode: () => 'direct', signal: new AbortController().signal,
    update: value => { task = value; }, client: {
      bulk: mode === 'remote' ? source.client : undefined,
      open: async () => ({ id: '11111111-1111-4111-8111-111111111111', name: task.name, size: task.size,
        revision: 'fixture', mimeType: 'application/octet-stream' }),
      read: async ({ offset, length }) => ({ offset, data: btoa('A'.repeat(length)) }),
      close: async () => {}, browse: async () => ({ entries: [], directory: '', parent: null, truncated: false }),
    } });
  render();
  return { id: task.id, downloadMs: performance.now() - start,
    path: await invoke<string>('fixture_download_path', { id: task.id }) };
}
async function restore(id: string) {
  const tasks = await downloadBackend()!.list();
  task = tasks.find(value => value.id === id)!; render();
  return { status: task.status, path: await invoke<string>('fixture_download_path', { id }) };
}
async function migrate() {
  const legacyTask = { ...newTask('local', 4096), received: 4096, status: 'ready' as const };
  await legacy.storeChunk(legacyTask, 0, new Blob([new Uint8Array(4096).fill(65)]));
  await downloadBackend()!.list();
  const db = await legacy.openDownloadDatabase();
  const remaining = await legacy.result(db.transaction('chunks').objectStore('chunks').count());
  task = (await downloadBackend()!.list()).find(value => value.id === legacyTask.id)!;
  return { remaining, status: task.status, id: task.id };
}
async function measure(action: 'reveal' | 'open') {
  const start = performance.now();
  await (action === 'open' ? openDesktopDownload : revealDesktopDownload)(task);
  return { action, ms: performance.now() - start };
}
function Harness() {
  const [busy, setBusy] = useState(false);
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: [theme.defaultAlgorithm, theme.compactAlgorithm] }}>
    <DownloadWorkspace tasks={[task]} owner={task.source.owner} busy={busy} error="" allowReveal
      removeTasks={async () => {}} run={async (_task, operation) => {
        setBusy(true);
        try { await measure(operation === 'open' ? 'open' : 'reveal'); }
        finally { setBusy(false); }
      }} />
  </ConfigProvider></ApplicationTypography>;
}
declare global { interface Window { downloadOpenFixture: {
  seed: typeof seed; measure: typeof measure; restore: typeof restore; migrate: typeof migrate;
} } }
window.downloadOpenFixture = { seed, measure, restore, migrate };
