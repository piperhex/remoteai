import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { ConfigProvider, theme } from 'antd';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { DownloadWorkspace } from '../../../../shared/downloads/desktop/DownloadWorkspace';
import { ApplicationTypography } from '../../../../shared/appearance/ApplicationTypography';
import { setGuiLanguage } from '../../../../shared/localization/uiText';
import { storeChunk, downloadContent } from '../../../../shared/downloads/storage';
import { verifySnapshot } from '../../../../shared/downloads/saveDownload';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { openDesktopDownload, revealDesktopDownload } from '../../src/downloads/openDownload';
import '../../../../shared/downloads/styles.css';
import '../../src/styles.css';
import 'antd/dist/reset.css';

setGuiLanguage('zh');
const MIB = 1024 * 1024;
const root = createRoot(document.getElementById('root')!);
let task: DownloadTask;

async function seed(mode: 'local' | 'remote', mib = 192) {
  const size = mib * MIB;
  const bytes = new Uint8Array(MIB).fill(65);
  const hash = sha256.create();
  for (let i = 0; i < mib; i++) hash.update(bytes);
  task = { id: crypto.randomUUID(), name: 'download-performance.bin', size, received: size,
    status: 'ready', verified: true, createdAt: Date.now(), completedAt: Date.now(), message: '', revision: 'fixture-1',
    source: { owner: mode, deviceId: mode, deviceName: mode === 'local' ? '此电脑' : '办公电脑',
      path: 'C:/fixture/download-performance.bin', scope: 'computer' },
    manifest: { version: 1, algorithm: 'sha256', fileHash: bytesToHex(hash.digest()),
      manifestId: 'fixture', size, blockSize: MIB, blockCount: mib, sourceVersion: 'fixture' } };
  for (let offset = 0; offset < size; offset += MIB) await storeChunk(task, offset, new Blob([bytes]));
  root.render(<Harness key={task.id} />);
  return task.id;
}

async function legacyReveal() {
  const blob = await downloadContent(task);
  await verifySnapshot(task, blob);
  const id = await invoke<string>('download_file_action', {
    request: { action: 'begin', name: task.name, size: blob.size },
  });
  for (let offset = 0; offset < blob.size; offset += 256 * 1024) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + 256 * 1024).arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    await invoke('fixture_legacy_write', { id, data: btoa(binary) });
  }
  await invoke('download_file_action', { request: { action: 'reveal', id } });
  return invoke<string>('fixture_cached_path', { id });
}

async function measure(action: 'legacy' | 'reveal' | 'open') {
  const start = performance.now();
  const path = action === 'legacy' ? await legacyReveal()
    : await (action === 'open' ? openDesktopDownload : revealDesktopDownload)(task);
  return { action, ms: performance.now() - start, path };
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

declare global { interface Window { downloadOpenFixture: { seed: typeof seed; measure: typeof measure } } }
window.downloadOpenFixture = { seed, measure };
