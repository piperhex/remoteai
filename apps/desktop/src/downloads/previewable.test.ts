import { expect, it } from 'vitest';
import { canPreviewWorkspaceDownload } from '../../../../shared/downloads/desktop/previewable';
import { canPreviewCompletedDownload } from '../../../../shared/downloads/previewCompletedDownload';
import { MEBIBYTE } from '../../../../shared/file-preview/jsonHighlightLimit';
import type { DownloadTask } from '../../../../shared/downloads/types';

function saved(name: string, size = 1024): DownloadTask {
  return { id: 'id', status: 'completed', source: { owner: 'user', deviceId: 'local', scope: 'computer',
    deviceName: 'desktop', path: name }, received: size, size, name, message: '', createdAt: 1 };
}

it.each(['Report.PDF', 'budget.XLSX', 'readme.MD', 'page.html', 'part.xhtml', 'photo.jfif', 'file.svg', 'music.mp3',
  'video.webm', 'source.vue', 'build.gradle', 'log.txt', 'Makefile', '.env.local', 'README', 'data.csv'])(
  'offers AgentHub preview for %s', name => {
    expect(canPreviewWorkspaceDownload(saved(name))).toBe(true);
    expect(canPreviewCompletedDownload(saved(name), 'direct')).toBe(true);
  });

it.each(['setup.exe', 'installer.msi', 'app.apk', 'archive.zip', 'data.bin', 'budget.xls', 'untitled.unknown'])(
  'keeps the existing opener for %s', name => {
    expect(canPreviewWorkspaceDownload(saved(name))).toBe(false);
    expect(canPreviewCompletedDownload(saved(name), 'direct')).toBe(false);
  });

it('respects the text and JSON reader limits without applying them to binary media or streamed HTML', () => {
  expect(canPreviewWorkspaceDownload(saved('page.md', 2 * MEBIBYTE))).toBe(true);
  expect(canPreviewWorkspaceDownload(saved('page.md', 2 * MEBIBYTE + 1))).toBe(false);
  expect(canPreviewWorkspaceDownload(saved('map.geojson', 100 * MEBIBYTE))).toBe(true);
  expect(canPreviewWorkspaceDownload(saved('data.json', 100 * MEBIBYTE + 1))).toBe(false);
  for (const name of ['video.mts', 'recording.mp4', 'catalog.pdf', 'index.html']) {
    expect(canPreviewWorkspaceDownload(saved(name, 200 * MEBIBYTE))).toBe(true);
  }
});

it('applies the phone reader memory limit to locally saved PDFs', () => {
  expect(canPreviewCompletedDownload(saved('local.pdf', 64 * MEBIBYTE), 'direct')).toBe(true);
  expect(canPreviewCompletedDownload(saved('local.pdf', 64 * MEBIBYTE + 1), 'direct')).toBe(false);
});

it('uses the workbook renderer limit on every download preview surface', () => {
  for (const canPreview of [canPreviewWorkspaceDownload, canPreviewCompletedDownload]) {
    expect(canPreview(saved('sales.xlsx', 50 * MEBIBYTE))).toBe(true);
    expect(canPreview(saved('sales.xlsx', 50 * MEBIBYTE + 1))).toBe(false);
  }
});

it('requires a finished, confirmed file and rejects invalid metadata', () => {
  const file = saved('test.pdf');
  expect(canPreviewWorkspaceDownload({ ...file, status: 'ready' })).toBe(true);
  for (const status of ['downloading', 'saving', 'queued', 'paused', 'failed', 'verifying'] as const) {
    expect(canPreviewWorkspaceDownload({ ...file, status })).toBe(false);
  }
  for (const size of [NaN, -1, Infinity, 1.2]) expect(canPreviewWorkspaceDownload(saved(file.name, size))).toBe(false);
  const browser = { id: 'browser', sequence: 1, awaitingConfirmation: true, canResume: false };
  expect(canPreviewWorkspaceDownload({ ...file, browser })).toBe(false);
  expect(canPreviewWorkspaceDownload({ ...file, browser: { ...browser, awaitingConfirmation: false } })).toBe(true);
});
