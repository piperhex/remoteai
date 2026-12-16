import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { AttachmentBroker } from './lounge-attachments-support';
import { Directory } from './replica-support';
import { back, capture, canvasName, create, draw, editor, elements, ready, records,
  rows, start, sync, title, visit } from './boards-support';

test('a board is transferred only when opened and the downloaded replica works offline', async ({ page, browser }) => {
  const peers = new AttachmentBroker();
  const cloud = new Directory();
  await start(page, { mode: 'local', cloud, peers });
  await visit(page, 'local', 'local-light-discover');
  await capture(page, 'local-light-empty');
  await create(page);
  await draw(page);
  await expect.poll(() => elements(page)).toEqual(['rectangle']);
  await expect(page.locator('.boards-status')).toContainText('本机副本', { timeout: 15_000 });
  await capture(page, 'local-light-canvas');
  await back(page);
  await capture(page, 'local-light-list');
  await page.getByRole('button', { name: '返回发现' }).click();
  await expect(page.locator('.boards-page')).toBeHidden();
  const second = await browser.newPage({ viewport: { width: 393, height: 810 }, hasTouch: true });
  try {
    const storage = await start(second, { mode: 'phone', dark: true, peers, cloud });
    await visit(second, 'phone', 'phone-dark-discover');
    await expect(rows(second)).toContainText('其他设备');
    expect(peers.events).not.toContain('board-connect');
    await capture(second, 'phone-dark-remote');
    await rows(second).first().click();
    await ready(second);
    await expect.poll(() => elements(second)).toEqual(['rectangle']);
    expect(peers.events).toContain('board-connect');
    expect(peers.relayFrames).toBeGreaterThan(0);
    expect(peers.recoveryRequests).toBe(1);
    await expect(second.locator('.boards-status')).toContainText('本机副本');
    await capture(second, 'phone-dark-canvas');
    await page.close();
    storage.offline = true;
    await visit(second, 'phone');
    await rows(second).first().click();
    await ready(second);
    await expect.poll(() => elements(second)).toEqual(['rectangle']);
    expect(peers.recoveryRequests).toBe(1);
    expect(JSON.stringify(cloud.list())).not.toContain('rectangle');
  } finally { await second.close(); }
});

test('WebRTC delivers drawings and embedded images even with bulk relay packets dropped', async ({ page, browser }) => {
  const peers = new AttachmentBroker();
  peers.dropBulkRelay = true;
  const cloud = new Directory();
  await start(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page);
  await draw(page, 'ellipse');
  const board = editor(page);
  const canvas = board.locator('canvas.interactive');
  const png = readFileSync('src-tauri/icons/128x128@2x.png');
  const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
  await board.locator('label:has([data-testid=toolbar-image])').first().click();
  await (await chooser).setFiles({ name: 'local-only.png', mimeType: 'image/png', buffer: png });
  await canvas.click({ position: { x: 238, y: 310 } });
  await expect.poll(() => elements(page), { timeout: 10_000 }).toContain('image');
  await expect(page.locator('.boards-status')).toContainText('本机副本', { timeout: 10_000 });
  const scene = (await records(page))[0].copy!.scene;
  expect(scene).toContain('data:image/png');
  const second = await browser.newPage();
  try {
    await start(second, { mode: 'web', cloud, peers, dark: true });
    await visit(second, 'web');
    await rows(second).first().click();
    await ready(second);
    await expect.poll(async () => (await records(second))[0].copy?.scene === scene).toBe(true);
    expect(peers.signalFrames).toBeGreaterThan(0);
    expect(peers.droppedPackets).toBeGreaterThan(0);
    expect(JSON.stringify(cloud.puts)).not.toMatch(/ellipse|data:image|\.png/);
    await capture(second, 'web-dark-embedded-image');
  } finally { await second.close(); }
});

test('a new server revision leaves the open canvas intact until the user asks for it', async ({ page, browser }) => {
  const peers = new AttachmentBroker();
  const cloud = new Directory();
  await start(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page);
  await draw(page);
  await expect.poll(() => elements(page)).toEqual(['rectangle']);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  const previous = cloud.list().entries[0].revision;
  const mobile = await browser.newPage({ viewport: { width: 393, height: 810 }, hasTouch: true });
  try {
    await start(mobile, { mode: 'phone', dark: true, cloud, peers });
    await visit(mobile, 'phone');
    await rows(mobile).first().click();
    await ready(mobile);
    expect(peers.recoveryRequests).toBe(1);
    await draw(page, 'ellipse', 100);
    await expect.poll(() => elements(page)).toEqual(['rectangle', 'ellipse']);
    await expect.poll(() => cloud.list().entries[0].revision).toBe(previous + 1);
    const writes = cloud.puts.length;
    await sync(mobile);
    await expect(mobile.locator('.boards-notice')).toContainText('已有版本 ' + (previous + 1));
    await expect(mobile.locator('.boards-status')).toContainText('版本 ' + previous);
    expect(await elements(mobile)).toEqual(['rectangle']);
    expect(peers.recoveryRequests).toBe(1);
    await capture(mobile, 'phone-dark-newer');
    await mobile.getByRole('button', { name: '获取最新版' }).click();
    await expect.poll(() => elements(mobile), { timeout: 15_000 }).toEqual(['rectangle', 'ellipse']);
    await expect(mobile.locator('.boards-status')).toContainText('版本 ' + (previous + 1));
    await expect(mobile.locator('.boards-notice')).toHaveCount(0);
    await ready(mobile);
    expect(peers.recoveryRequests).toBe(2);
    expect(cloud.puts).toHaveLength(writes);
    await capture(mobile, 'phone-dark-latest');
  } finally { await mobile.close(); }
});

test('unavailable peers leave the list entry intact and never upload a blank canvas', async ({ page }) => {
  const cloud = new Directory();
  cloud.seed(1, '花园平面图 ');
  await start(page, { mode: 'web', cloud, peers: new AttachmentBroker() });
  await visit(page, 'web');
  await rows(page).first().click();
  await expect(page.locator('.boards-notice')).toContainText('暂时无法获取画板', { timeout: 30_000 });
  await expect(title(page)).not.toBeEditable();
  await expect(page.locator('.boards-editor')).toHaveCount(0);
  await capture(page, 'web-light-missing');
  await back(page);
  await expect(rows(page)).toHaveCount(1);
  expect(cloud.puts).toHaveLength(0);
});

test('concurrent offline edits fork and deletion removes only the intended board', async ({ page, browser }) => {
  const cloud = new Directory();
  const peers = new AttachmentBroker();
  await start(page, { mode: 'remote', cloud, peers });
  await visit(page, 'remote');
  await create(page);
  await draw(page);
  await expect.poll(() => elements(page)).toEqual(['rectangle']);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  const second = await browser.newPage();
  try {
    const preferences = await start(second, { mode: 'web', cloud, peers, dark: true });
    await visit(second, 'web');
    await rows(second).first().click();
    await ready(second);
    preferences.offline = true;
    await draw(second, 'diamond', 100);
    await expect.poll(() => elements(second)).toEqual(['rectangle', 'diamond']);
    await expect(second.locator('.boards-notice')).toContainText('暂时无法同步');
    await draw(page, 'ellipse', -85);
    await expect.poll(() => elements(page)).toEqual(['rectangle', 'ellipse']);
    await expect(page.locator('.boards-status')).toContainText('本机副本');
    preferences.offline = false;
    await sync(second);
    await expect(second.locator('.boards-notice')).toContainText('另存为新画板');
    const fork = '副本 · ' + canvasName;
    await expect(title(second)).toHaveValue(fork);
    await expect.poll(() => elements(second, fork)).toEqual(['rectangle', 'diamond']);
    await capture(second, 'web-dark-conflict');
    await back(second);
    await rows(second).filter({ has: second.getByText(canvasName, { exact: true }) }).click();
    await expect.poll(() => elements(second), { timeout: 15_000 }).toEqual(['rectangle', 'ellipse']);
    await ready(second);
    await back(second);
    await rows(second).filter({ hasText: fork }).click();
    await ready(second);
    await second.getByRole('button', { name: '删除画板' }).click();
    const dialog = second.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toHaveClass(/-(appear|enter|leave)/);
    await expect(dialog).toHaveCSS('opacity', '1');
    await capture(second, 'web-dark-confirm-delete');
    await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(dialog).toBeHidden();
    await expect(title(second)).toHaveValue(fork);
    expect(cloud.list().entries.filter(e => e.deleted)).toHaveLength(0);
    await second.getByRole('button', { name: '删除画板' }).click();
    await dialog.getByRole('button', { name: '删除画板' }).click();
    await expect(rows(second)).toHaveCount(1);
    await expect.poll(() => cloud.list().entries.filter(e => e.deleted).length).toBe(1);
    await sync(page);
    await back(page);
    await expect(rows(page)).toHaveCount(1);
    expect(JSON.stringify(cloud.puts)).not.toMatch(/rectangle|ellipse|diamond/);
  } finally { await second.close(); }
});
