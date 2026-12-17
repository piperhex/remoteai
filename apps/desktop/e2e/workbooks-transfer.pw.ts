import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { AttachmentBroker } from './lounge-attachments-support';
import { Directory } from './replica-support';
import { back, capture, edit, formula, frame, ready, row, select, start, visit } from './workbooks-support';

const name = '工作簿1';
const formulaText = '=SUM(5,12)';
const title = '跨设备核对';

async function sample(page: Page) {
  await page.locator('.workbook-add').click();
  await ready(page, name);
  await edit(page, 'A1', formulaText);
  const saved = page.waitForEvent('download');
  await frame(page).locator('.tools button').first().click();
  const files = unzipSync(await readFile(await (await saved).path()));
  // Include a private, incompressible custom part spanning several transfer chunks.
  const data = randomBytes(384 * 1024).toString('base64');
  files['customXml/item1.xml'] = strToU8('<sample>' + data + '</sample>');
  const buffer = Buffer.from(zipSync(files, { level: 0 }));
  const picked = page.waitForEvent('filechooser');
  await page.locator('.workbook-library button[title*="xlsx"]').click();
  await (await picked).setFiles({ name: title + '.xlsx', mimeType: 'application/octet-stream', buffer });
  await ready(page, title);
  await back(page);
  await expect(row(page).filter({ hasText: title })).toContainText('可离线打开', { timeout: 15_000 });
  return buffer;
}

test('an uncached export preserves every byte over WebRTC when bulk relay packets are dropped',
  async ({ page, browser }) => {
    const account = { cloud: new Directory(), peers: new AttachmentBroker() };
    account.peers.dropBulkRelay = true;
    await start(page, 'web', account);
    await visit(page, 'web');
    const original = await sample(page);
    const other = await browser.newPage();
    try {
      await start(other, 'web', account);
      await visit(other, 'web');
      const item = row(other).filter({ hasText: title });
      await expect(item).toContainText('在其他设备上');
      await item.click({ button: 'right' });
      const saved = other.waitForEvent('download', { timeout: 45_000 });
      await other.getByText('导出 .xlsx', { exact: true }).click();
      const file = await saved;
      expect(file.suggestedFilename()).toBe(title + '.xlsx');
      expect((await readFile(await file.path())).equals(original)).toBe(true);
      expect(account.peers.droppedPackets).toBeGreaterThan(0);
      expect(account.peers.signalFrames).toBeGreaterThan(0);
      await expect(item).toContainText('可离线打开');
      await page.close();
      await item.click();
      await ready(other, title);
      await select(other, 'A1');
      await expect(formula(other)).toHaveValue(formulaText);
      expect(account.peers.recoveryRequests).toBe(1);
      await capture(other, 'web-light-14-webrtc');
    } finally { await other.close(); }
  });

for (const mode of ['local', 'remote'] as const) {
  test(mode + ' continues editing and saving during a slow directory request', async ({ page }) => {
    const cloud = new Directory();
    const storage = await start(page, mode, { cloud });
    const respond = storage.workbookDirectory!;
    let resolve!: () => void;
    const pending = new Promise<void>(done => { resolve = done; });
    let requests = 0;
    storage.workbookDirectory = async input => {
      requests++;
      await pending;
      return respond(input);
    };
    try {
      await visit(page, mode);
      await expect.poll(() => requests).toBe(1);
      await page.locator('.workbook-add').click();
      await ready(page, name);
      await edit(page, 'A1', formulaText);
      await back(page);
      await expect(row(page)).toContainText('等待同步');
      await row(page).click();
      await ready(page, name);
      await select(page, 'A1');
      await expect(formula(page)).toHaveValue(formulaText);
      await expect(page.getByRole('button', { name: '同步工作簿列表' })).toBeDisabled();
      expect(requests).toBe(1);
      await capture(page, mode + '-light-14-pending');
    } finally { resolve(); }
    await expect(row(page)).toContainText('可离线打开', { timeout: 10_000 });
    expect(cloud.puts).toHaveLength(1);
  });
}
