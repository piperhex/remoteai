import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { AttachmentBroker } from './lounge-attachments-support';
import { back, body, capture, create, Directory, marker, name, rows, startNotes, sync, title, visit } from './notes-support';

async function append(page: Page, text: string) {
  await body(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(text);
  await expect(body(page)).toContainText(text);
  await page.keyboard.press('Control+s');
}

test('an account peer serves a note beyond the library and a second replica works offline',
  async ({ page, browser }) => {
    const peers = new AttachmentBroker();
    const cloud = new Directory();
    await startNotes(page, { mode: 'local', cloud, peers });
    await visit(page, 'local');
    await create(page);
    await page.getByRole('button', { name: '返回发现' }).click();
    await expect(page.locator('.notes-page')).toBeHidden();
    const second = await browser.newPage({ viewport: { width: 393, height: 810 }, hasTouch: true });
    try {
      const storage = await startNotes(second, { mode: 'phone', dark: true, peers, cloud });
      await visit(second, 'phone');
      await expect(rows(second)).toContainText('其他设备');
      await capture(second, 'phone-dark-remote');
      await rows(second).first().click();
      await expect(body(second)).toContainText(marker, { timeout: 30_000 });
      expect(peers.events).toContain('note-connect');
      expect(peers.relayFrames).toBeGreaterThan(0);
      expect(peers.recoveryRequests).toBe(1);
      await expect(second.locator('.notes-status')).toContainText('本机副本');
      await page.close();
      storage.offline = true;
      await visit(second, 'phone');
      await rows(second).first().click();
      await expect(body(second)).toContainText(marker, { timeout: 10_000 });
      expect(peers.recoveryRequests).toBe(1);
      expect(JSON.stringify(cloud.list())).not.toContain(marker);
    } finally { await second.close(); }
  });

test('simultaneous offline edits preserve both versions across reloads and deletion', async ({ page, browser }) => {
  const peers = new AttachmentBroker();
  const cloud = new Directory();
  await startNotes(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page);
  const second = await browser.newPage();
  try {
    const storage = await startNotes(second, { mode: 'web', dark: true, peers, cloud });
    await visit(second, 'web');
    await rows(second).first().click();
    await expect(body(second)).toContainText(marker, { timeout: 20_000 });
    storage.offline = true;
    await append(second, '海边');
    await expect(second.locator('.notes-notice')).toContainText('暂时无法同步');
    await append(page, '山顶');
    await expect(page.locator('.notes-status')).toContainText('本机副本');
    storage.offline = false;
    await sync(second);
    await expect(second.locator('.notes-notice')).toContainText('另存为新笔记');
    await expect(title(second)).toHaveValue('副本 · ' + name);
    await expect(rows(second)).toHaveCount(2);
    await expect(body(second)).toContainText('海边');
    await capture(second, 'web-dark-conflict');
    await rows(second).filter({ has: second.getByText(name, { exact: true }) }).click();
    await expect(title(second)).toHaveValue(name);
    await expect(body(second)).toContainText('山顶', { timeout: 15_000 });
    await visit(second, 'web');
    await rows(second).filter({ hasText: '副本 · ' + name }).click();
    await expect(body(second)).toContainText('海边');
    await second.getByRole('button', { name: '删除笔记' }).click();
    await second.getByRole('dialog').getByRole('button', { name: '删除笔记' }).click();
    await expect(rows(second)).toHaveCount(1);
    await expect.poll(() => cloud.list().entries.filter(e => e.deleted).length).toBe(1);
    await sync(page);
    await expect(rows(page)).toHaveCount(1);
    expect(JSON.stringify(cloud.puts)).not.toMatch(/海边|山顶|旅行手记/);
  } finally { await second.close(); }
});

test('WebRTC can finish a note transfer when relay data packets are dropped', async ({ page, browser }) => {
  const peers = new AttachmentBroker();
  peers.dropBulkRelay = true;
  const cloud = new Directory();
  const text = randomBytes(8192).toString('hex');
  await startNotes(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page, name, text);
  const second = await browser.newPage();
  try {
    await startNotes(second, { mode: 'web', cloud, peers });
    await visit(second, 'web');
    await rows(second).first().click();
    await expect(body(second)).toContainText(text, { timeout: 35_000 });
    expect(peers.signalFrames).toBeGreaterThan(0);
    expect(peers.droppedPackets).toBeGreaterThan(0);
    expect(JSON.stringify(cloud.list())).not.toContain(text);
  } finally { await second.close(); }
});

test('an unavailable peer never causes an empty replacement document', async ({ page }) => {
  const cloud = new Directory();
  cloud.seed(1);
  await startNotes(page, { mode: 'web', peers: new AttachmentBroker(), cloud });
  await visit(page, 'web');
  await rows(page).first().click();
  await expect(page.locator('.notes-notice')).toContainText('暂时无法获取正文', { timeout: 25_000 });
  await expect(title(page)).not.toBeEditable();
  await expect(page.locator('.notes-editor')).toHaveCount(0);
  await capture(page, 'web-light-missing');
  await back(page);
  expect(cloud.puts).toHaveLength(0);
});
