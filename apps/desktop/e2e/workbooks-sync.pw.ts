import { expect, test, type Page } from '@playwright/test';
import { AttachmentBroker } from './lounge-attachments-support';
import { Directory } from './replica-support';
import { cloudStorage, startDesktop } from './mind-map-support';
import { back, capture, captureDialog, edit, formula, frame, ready, row, select, start, sync, visit }
  from './workbooks-support';

const name = '工作簿1';
const first = '=SUM(120,34)';
const second = '=SUM(120,56)';
const updated = (page: Page) => expect(row(page).first()).toContainText('可离线打开', { timeout: 15_000 });

async function create(page: Page) {
  await page.locator('.workbook-add').click();
  await ready(page, name);
  await edit(page, 'A1', first);
  await back(page);
  await updated(page);
}

async function check(page: Page, value: string, title = name) {
  await ready(page, title);
  await select(page, 'A1');
  await expect(formula(page)).toHaveValue(value);
}

test('lists just metadata, transfers the package on demand, then reopens and edits offline',
  async ({ page, browser }) => {
    const account = { cloud: new Directory(), peers: new AttachmentBroker() };
    await start(page, 'local', account);
    await visit(page, 'local');
    await create(page);
    await capture(page, 'local-light-14-synced');
    const [entry] = account.cloud.list().entries;
    expect(entry.title).toEqual(name);
    await page.getByRole('button', { name: '返回发现' }).click();

    const phone = await browser.newPage({ isMobile: true, hasTouch: true });
    try {
      const storage = await start(phone, 'phone', account);
      await visit(phone, 'phone');
      await expect(row(phone)).toContainText('在其他设备上');
      await capture(phone, 'phone-light-14-remote');
      expect(account.peers.recoveryRequests).toBe(0);
      await row(phone).first().click();
      await check(phone, first);
      expect(account.peers.events).toContain('workbook-connect');
      expect(account.peers.relayFrames).toBeGreaterThan(0);
      await back(phone);
      await updated(phone);
      await capture(phone, 'phone-light-14-synced');
      await page.close();
      storage.offline = true;
      await visit(phone, 'phone');
      await row(phone).first().click();
      await check(phone, first);
      await edit(phone, 'A1', second);
      await back(phone);
      await expect(row(phone)).toContainText('等待同步');
      await capture(phone, 'phone-light-14-offline');
      await visit(phone, 'phone');
      await row(phone).first().click();
      await check(phone, second);
      await back(phone);
      expect(account.peers.recoveryRequests).toBe(1);
      storage.offline = false;
      await phone.evaluate(() => window.dispatchEvent(new Event('online')));
      await updated(phone);
      expect(account.cloud.entries.get(entry.id)?.revision).toBe(entry.revision + 1);
      expect(JSON.stringify(account.cloud.puts)).not.toMatch(/SUM|salt|sheet|bytes/);

      const remote = await browser.newPage();
      try {
        await start(remote, 'remote', { ...account, size: 19, dark: true });
        await visit(remote, 'remote');
        await expect(row(remote)).toContainText('在其他设备上');
        await capture(remote, 'remote-dark-19-remote');
        await row(remote).first().click();
        await check(remote, second);
        await capture(remote, 'remote-dark-19-from-phone');
      } finally { await remote.close(); }
    } finally { await phone.close(); }
  });

test('preserves an open editor while a newer version arrives and forks divergent edits',
  async ({ page, browser }) => {
    const account = { cloud: new Directory(), peers: new AttachmentBroker() };
    await start(page, 'web', account);
    await visit(page, 'web');
    await create(page);
    const peer = await browser.newPage();
    try {
      const storage = await start(peer, 'web', { ...account, size: 19, dark: true });
      await visit(peer, 'web');
      await row(peer).first().click();
      await check(peer, first);
      await row(page).first().click();
      await check(page, first);
      await edit(page, 'A1', second);
      await back(page);
      await updated(page);
      await sync(peer);
      await expect(peer.locator('.workbook-notice')).toContainText('有新版本');
      await check(peer, first);
      await capture(peer, 'web-dark-19-newer');
      await peer.getByRole('button', { name: '获取最新版' }).click();
      await check(peer, second);
      await expect(frame(peer).locator('.title [role=status]')).toHaveText('已保存到本机');
      await expect(peer.locator('.workbook-notice')).toHaveCount(0);
      storage.offline = true;
      await edit(peer, 'A1', '99');
      await back(peer);
      await expect(row(peer)).toContainText('等待同步');
      await row(page).first().click();
      await check(page, second);
      await edit(page, 'A1', '88');
      await back(page);
      await updated(page);
      storage.offline = false;
      await sync(peer);
      await expect(row(peer)).toHaveCount(2);
      await expect(peer.locator('.workbook-notice')).toContainText('另存为副本');
      await capture(peer, 'web-dark-19-conflict');
      const copy = name + '（副本）';
      await row(peer).getByText(copy, { exact: true }).click();
      await check(peer, '99', copy);
      await row(peer).getByText(name, { exact: true }).click();
      await check(peer, '88');
      await expect.poll(() => account.cloud.entries.size).toBe(2);
      await sync(page);
      await row(page).getByText(copy, { exact: true }).click();
      await check(page, '99', copy);
    } finally { await peer.close(); }
  });

test('a missing peer offers retry and a directory-only rename retains the key', async ({ page, browser }) => {
  const account = { cloud: new Directory(), peers: new AttachmentBroker() };
  await start(page, 'web', account);
  await visit(page, 'web');
  await create(page);
  const [entry] = account.cloud.list().entries;
  await page.goto('about:blank');
  const peer = await browser.newPage({ isMobile: true, hasTouch: true });
  try {
    await start(peer, 'phone', { ...account, size: 19, dark: true });
    await visit(peer, 'phone');
    await row(peer).first().click();
    await expect(peer.locator('.workbook-notice')).toContainText('暂时无法获取工作簿', { timeout: 30_000 });
    await expect(row(peer)).toHaveCount(1);
    await capture(peer, 'phone-dark-19-missing');
    await peer.getByRole('button', { name: '关闭提示' }).click();
    await row(peer).first().click({ button: 'right' });
    await peer.getByText('重命名', { exact: true }).click();
    await peer.getByRole('textbox', { name: '工作簿名称' }).fill('项目预算');
    await peer.getByRole('button', { name: '保存', exact: true }).click();
    await expect.poll(() => account.cloud.entries.get(entry.id)?.title).toBe('项目预算');
    expect(account.cloud.entries.get(entry.id)?.versionKey).toBe(entry.versionKey);
    await row(peer).first().click();
    await expect(peer.locator('.workbook-notice')).toContainText('暂时无法获取工作簿', { timeout: 30_000 });
    await visit(page, 'web');
    await expect(row(page)).toContainText('项目预算');
    await peer.getByRole('button', { name: '重试' }).click();
    await check(peer, first, '项目预算');
    await back(peer);
    await row(peer).first().click({ button: 'right' });
    await peer.getByText('删除工作簿', { exact: true }).click();
    await expect(peer.getByText(/所有设备都会移除/)).toBeVisible();
    await captureDialog(peer, 'phone-dark-19-remove');
    await peer.getByRole('button', { name: '删除工作簿' }).click();
    await expect.poll(() => account.cloud.entries.get(entry.id)?.deleted).toBe(true);
    await sync(page);
    await expect(row(page)).toHaveCount(0);
    await expect(row(peer)).toHaveCount(0);
  } finally { await peer.close(); }
});

test('restores the only cached package if a rename supersedes an offline delete', async ({ page }) => {
  const cloud = new Directory();
  const storage = await start(page, 'web', { cloud });
  await visit(page, 'web');
  await create(page);
  const [entry] = cloud.list().entries;
  storage.offline = true;
  await row(page).first().click({ button: 'right' });
  await page.getByText('删除工作簿', { exact: true }).click();
  await page.getByRole('button', { name: '删除工作簿' }).click();
  await expect(row(page)).toHaveCount(0);
  await visit(page, 'web');
  await expect(row(page)).toHaveCount(0);
  const title = '项目预算';
  cloud.put(entry.id, { title, deleted: false, versionKey: entry.versionKey, revision: entry.revision });
  storage.offline = false;
  await sync(page);
  await expect(row(page)).toContainText(title);
  await updated(page);
  await row(page).first().click();
  await check(page, first, title);
  expect(cloud.puts).toHaveLength(2);
});

test('signed-out desktop workbooks stay in the private local collection', async ({ page }) => {
  const storage = cloudStorage();
  storage.signedOut = true;
  const calls: unknown[] = [];
  storage.workbookDirectory = request => { calls.push(request); return { entries: [] }; };
  await startDesktop(page, storage, () => ({}));
  await visit(page, 'local');
  await expect(page.getByText(/工作簿只保存在本机/)).toBeVisible();
  await page.locator('.workbook-add').click();
  await ready(page, name);
  await edit(page, 'A1', first);
  await back(page);
  await expect(row(page)).toContainText('已保存到本机');
  await capture(page, 'local-signed-out-private');
  expect(calls).toHaveLength(0);
  storage.signedOut = false;
  await visit(page, 'local');
  await expect.poll(() => calls.length).toBeGreaterThan(0);
  await expect(row(page)).toHaveCount(0);
  expect(calls).toEqual(expect.arrayContaining([{ operation: 'list' }]));
  expect(JSON.stringify(calls)).not.toContain('put');
});
