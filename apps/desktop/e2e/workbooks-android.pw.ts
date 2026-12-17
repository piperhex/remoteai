import { expect, test } from '@playwright/test';
import { AttachmentBroker } from './lounge-attachments-support';
import { androidReplica } from './replica-android';
import { Directory } from './replica-support';
import { back, capture, edit, formula, ready, row, select, start, visit } from './workbooks-support';

const serial = process.env.WORKBOOKS_ANDROID_SERIAL;
if (serial) test('Android edits a Web workbook offline and serves it to a fresh desktop', async ({ page, browser }) => {
  test.setTimeout(600_000);
  const cloud = new Directory(), peers = new AttachmentBroker();
  const title = '工作簿1';
  await start(page, 'web', { cloud, peers });
  await visit(page, 'web');
  await page.locator('.workbook-add').click();
  await ready(page, title);
  await edit(page, 'A1', '=SUM(120,34)');
  await back(page);
  await expect(row(page)).toContainText('可离线打开', { timeout: 15_000 });
  const [initial] = cloud.list().entries;
  await androidReplica({ kind: 'workbooks', page, cloud, peers, serial,
    fields: { WORKBOOKS_TITLE: title } }, async () => {
    expect(page.isClosed()).toBe(true);
    expect(peers.recoveryRequests).toBe(1);
    await expect.poll(() => cloud.entries.get(initial.id)?.revision).toBe(initial.revision + 1);
    const desktop = await browser.newPage();
    try {
      await start(desktop, 'remote', { dark: true, cloud, peers });
      await visit(desktop, 'remote');
      await row(desktop).first().click();
      await ready(desktop, title);
      await select(desktop, 'A1');
      await expect(formula(desktop)).toHaveValue('=SUM(120,34)');
      await select(desktop, 'B1');
      await expect(formula(desktop)).toHaveValue('=SUM(31,11)');
      await capture(desktop, 'remote-dark-14-from-android');
    } finally { await desktop.close(); }
  });
  expect(peers.recoveryRequests).toBe(2);
  expect(peers.relayFrames).toBeGreaterThan(0);
  expect(JSON.stringify(cloud.puts)).not.toMatch(/SUM|sheet|bytes|salt/);
});
