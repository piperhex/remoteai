import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { AttachmentBroker } from './lounge-attachments-support';
import { androidReplica } from './replica-android';
import { create, Directory, startNotes, sync, visit } from './notes-support';

const serial = process.env.NOTES_TREE_ANDROID_SERIAL;
const title = '湖边散步';
const content = '清晨出发，带相机和雨伞。';
const top = '旅行计划';
const child = '周末出行';
const other = '摄影资料';
const folder = (title: string, parentId = '') => ({ id: randomUUID(), title, parentId });

// Opt in with a physical phone and a fresh, isolated -PnotesTest installation.
if (serial) test('Android moves folders, exports a browser-only note and restores expansion', async ({ page }) => {
  test.setTimeout(600_000);
  const cloud = new Directory();
  const peers = new AttachmentBroker();
  const root = folder(top);
  cloud.tree = { revision: 1, folders: [root, folder(child, root.id), folder(other)], placements: [] };
  await startNotes(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page, title, content);
  await androidReplica({
    kind: 'notes', page, cloud, peers, serial, folders: true,
    fields: { NOTES_TITLE: top, NOTES_CHILD: child, NOTES_DOCUMENT: title, NOTES_SIBLING: other },
  }, async () => {
    await sync(page);
    await page.getByRole('button', { name: '展开全部' }).click();
    await expect(page.getByRole('treeitem', { name: title })).toHaveAttribute('aria-level', '3');
    await expect(page.locator('.notes-name')).toHaveValue(title);
  });
  const data = await readFile('../../.codex-tmp/notes/screenshots/android-tree.zip');
  const archive = await JSZip.loadAsync(data, { checkCRC32: true });
  const path = child + '/' + title + '.md';
  expect(Object.keys(archive.files).sort()).toEqual([child + '/', path]);
  expect(await archive.file(path)!.async('string')).toContain(content);
  expect(peers.recoveryRequests).toBeGreaterThan(0);
  expect(cloud.tree.folders.filter(folder => !folder.parentId).map(folder => folder.title)).toEqual([other]);
  expect(cloud.tree.placements).toEqual([]);
  expect(cloud.puts.at(-1)?.deleted).toBe(true);
});
