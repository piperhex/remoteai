import { expect, test, type Page } from '@playwright/test';
import { setupLounge } from './lounge-support';
import { openLoungeAction } from './lounge-mobile-actions';

const webURL = process.env.LOUNGE_TEST_WEB_URL ?? 'http://127.0.0.1:1486/web/';
const messages = (page: Page) => page.locator('[data-lounge-message-key]');
const broadcast = (index: number) => ({
  type: 'message', id: `group-${index}`, text: `群聊存档 ${String(index).padStart(3, '0')}`, images: [],
  sender: { id: 'bob', account: 'bob' }, sentAt: new Date(Date.UTC(2026, 0, 2, 3, 4, index)).toISOString(),
});
test.setTimeout(120_000);

declare global {
  interface Window {
    groupWrites: {
      fail: boolean; hold: boolean; leaveEmpty: boolean; started: number; aborted: number; emptyWrites: number;
    };
  }
}

// Keep the browser's transaction and event ordering intact, including partial writes before an abort.
async function controlWrites(page: Page) {
  await page.addInitScript(() => {
    const state = window.groupWrites = {
      fail: false, hold: false, leaveEmpty: false, started: 0, aborted: 0, emptyWrites: 0,
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      const tx = this.transaction;
      if (tx.db.name !== 'remoteai-lounge-history-v1' || this.name !== 'metadata') return request;
      state.started++;
      request.addEventListener('success', () => {
        const next = () => {
          if (state.hold) this.get(request.result).onsuccess = next;
          else if (state.fail) {
            state.aborted++;
            const key = request.result;
            tx.abort();
            // Simulate WebKit retaining an empty out-of-line key after the transaction was rolled back.
            if (state.leaveEmpty) {
              const seed = tx.db.transaction('content', 'readwrite');
              seed.objectStore('content').put(undefined, key);
              seed.oncomplete = () => { state.emptyWrites++; };
            }
          }
        };
        next();
      });
      return request;
    };
  });
}

async function counts(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('remoteai-lounge-history-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(['metadata', 'content']);
    const metadata = tx.objectStore('metadata').count(), content = tx.objectStore('content').count();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return [metadata.result, content.result];
  });
}

async function openGroup(page: Page, mobile = false) {
  if (mobile) {
    await page.getByRole('tab', { name: '发现', exact: true }).click();
    await page.locator('.discovery-lounge').click();
    await page.getByRole('button', { name: '群聊', exact: true }).click();
  } else await page.getByRole('button', { name: '在线交流', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
}

async function clearGroup(page: Page) {
  await openLoungeAction(page, '历史记录');
  await page.getByRole('button', { name: '清空历史记录' }).click();
  const dialog = page.getByRole('dialog', { name: '清空当前会话的历史记录？' });
  await dialog.getByRole('button', { name: '清空历史记录' }).click();
  await expect(messages(page)).toHaveCount(0);
}

// Wait for an ordered socket frame, then drain the local commit queue. The badge itself caps at 99+.
async function inspectGroup(page: Page, relay: Awaited<ReturnType<typeof setupLounge>>, barrier: number) {
  relay.frame({ type: 'policy', policy: { moderator: true, mutedUntil: null }, onlineCount: barrier });
  await page.waitForFunction(value => window.loungeFixture.controller.snapshot().onlineCount === value, barrier);
  return page.evaluate(async () => {
    const controller = window.loungeFixture.controller;
    await controller.searchHistory({ query: '' });
    const snapshot = controller.snapshot();
    return { unread: snapshot.unreadByConversation[''] ?? 0, error: snapshot.historyError,
      ids: snapshot.messages.map(row => row.id) };
  });
}

test('rebroadcasts beyond the recent 200 never increase unread or move old rows to the end', async ({ page }) => {
  const relay = await setupLounge(page);
  await page.goto('/e2e/lounge-harness.html'); await relay.ready();
  for (let i = 0; i < 320; i++) relay.frame(broadcast(i));
  const original = await inspectGroup(page, relay, 1);
  expect(original).toEqual({ unread: 320, error: false,
    ids: Array.from({ length: 200 }, (_, i) => broadcast(i + 120).id) });
  for (let i = 0; i < 70; i++) relay.frame({ ...broadcast(i), sentAt: new Date(Date.now() + i).toISOString() });
  expect(await inspectGroup(page, relay, 2)).toEqual(original);
  for (let i = 0; i < 70; i++) relay.frame(broadcast(i));
  expect(await inspectGroup(page, relay, 3)).toEqual(original);
  // A fresh controller has no in-memory keys for the oldest 70 rows.
  await page.reload();
  await page.waitForFunction(() => window.loungeFixture.controller.snapshot().messages.length === 200);
  await page.waitForFunction(() => window.loungeFixture.controller.snapshot().status === 'connected');
  for (let i = 0; i < 70; i++) relay.frame({ ...broadcast(i), sentAt: new Date(Date.now() + i).toISOString() });
  expect(await inspectGroup(page, relay, 4)).toEqual({ ...original, unread: 0 });
  for (let i = 0; i < 70; i++) relay.frame(broadcast(i));
  expect(await inspectGroup(page, relay, 5)).toEqual({ ...original, unread: 0 });
  expect(await counts(page)).toEqual([320, 320]);
  await page.evaluate(() => window.loungeFixture.controller.clearHistory(''));
  await page.reload();
  await expect.poll(() => relay.count()).toBe(3);
  await page.waitForFunction(() => window.loungeFixture.controller.snapshot().status === 'connected');
  for (let i = 0; i < 320; i++) relay.frame({ ...broadcast(i), sentAt: new Date(Date.now() + i + 1).toISOString() });
  expect(await inspectGroup(page, relay, 6)).toEqual({ unread: 0, error: false, ids: [] });
  expect(await counts(page)).toEqual([0, 0]);
});

test('each open controller sees old exact frames once even after 600 later broadcasts', async ({ page }) => {
  const other = await page.context().newPage();
  const first = await setupLounge(page), second = await setupLounge(other);
  await Promise.all([page, other].map(tab => tab.goto('/e2e/lounge-harness.html')));
  await Promise.all([first.ready(), second.ready()]);
  for (let i = 0; i <= 600; i++) first.frame(broadcast(i));
  const original = await inspectGroup(page, first, 1);
  expect(original.unread).toBe(601);
  // The other tab can be suspended while the first receives and archives all later frames.
  for (let i = 0; i <= 600; i++) second.frame(broadcast(i));
  expect(await inspectGroup(other, second, 1)).toEqual(original);
  for (const [tab, relay] of [[page, first], [other, second]] as const) {
    relay.frame(broadcast(0));
    expect(await inspectGroup(tab, relay, 2)).toEqual(original);
  }
  expect(await counts(page)).toEqual([601, 601]);
});

test('aborting a second observer never deletes the other tab’s committed copy', async ({ page }) => {
  const other = await page.context().newPage();
  await controlWrites(other);
  const first = await setupLounge(page), second = await setupLounge(other);
  await Promise.all([page, other].map(tab => tab.goto('/e2e/lounge-harness.html')));
  await Promise.all([first.ready(), second.ready()]);
  for (const [tab, relay] of [[page, first], [other, second]] as const) {
    expect(await inspectGroup(tab, relay, 10)).toEqual({ unread: 0, ids: [], error: false });
  }
  first.frame(broadcast(0));
  const expected = { unread: 1, ids: [broadcast(0).id], error: false };
  expect(await inspectGroup(page, first, 1)).toEqual(expected);
  await other.evaluate(() => { window.groupWrites.fail = true; });
  second.frame(broadcast(0));
  expect(await inspectGroup(other, second, 1)).toEqual({ unread: 0, error: true, ids: [] });
  expect(await counts(page)).toEqual([1, 1]);
  await other.evaluate(async () => {
    window.groupWrites.fail = false;
    await window.loungeFixture.controller.retryHistory();
  });
  second.frame(broadcast(0));
  expect(await inspectGroup(other, second, 2)).toEqual(expected);
  expect(await inspectGroup(page, first, 2)).toEqual(expected);
  expect(await counts(page)).toEqual([1, 1]);
});

test('clear covers 30 failed broadcasts even when a retry gets a new server timestamp', async ({ page }) => {
  await controlWrites(page);
  const relay = await setupLounge(page);
  await page.goto('/e2e/lounge-harness.html'); await relay.ready();
  await page.evaluate(() => { window.groupWrites.fail = true; });
  for (let i = 0; i < 30; i++) relay.frame(broadcast(i));
  expect(await inspectGroup(page, relay, 1)).toEqual({ unread: 0, error: true, ids: [] });
  expect(await counts(page)).toEqual([0, 0]);
  await page.evaluate(async () => {
    const controller = window.loungeFixture.controller;
    await controller.clearHistory('');
    window.groupWrites.fail = false;
    await controller.retryHistory();
  });
  expect(await inspectGroup(page, relay, 2)).toEqual({ unread: 0, error: false, ids: [] });
  for (let i = 0; i < 30; i++) relay.frame({ ...broadcast(i), sentAt: new Date(Date.now() + i + 1).toISOString() });
  expect(await inspectGroup(page, relay, 3)).toEqual({ unread: 0, error: false, ids: [] });
  expect(await counts(page)).toEqual([0, 0]);
  await page.reload();
  await page.waitForFunction(() => window.loungeFixture.controller.snapshot().status === 'connected');
  for (let i = 0; i <= 30; i++) relay.frame({ ...broadcast(i), sentAt: new Date(Date.now() + i + 1).toISOString() });
  expect(await inspectGroup(page, relay, 4)).toEqual({ unread: 1, error: false, ids: [broadcast(30).id] });
  expect(await counts(page)).toEqual([1, 1]);
});

test('a slow group burst is durable at first display and immediately searchable after reload', async ({ page }) => {
  await controlWrites(page);
  const relay = await setupLounge(page, true);
  await page.goto(webURL); await relay.ready(); await openGroup(page);
  await page.evaluate(() => { window.groupWrites.hold = true; });
  relay.frame(broadcast(0));
  await expect.poll(() => page.evaluate(() => window.groupWrites.started)).toBe(1);
  for (let index = 1; index < 100; index++) relay.frame(broadcast(index));
  await expect(messages(page)).toHaveCount(0);
  await page.evaluate(() => { window.groupWrites.hold = false; });
  await expect(messages(page)).toHaveCount(100, { timeout: 30_000 });
  await page.reload();
  await openGroup(page);
  await expect(messages(page)).toHaveCount(100);
  expect(await counts(page)).toEqual([100, 100]);
  await expect(messages(page).locator('.lounge-text')).toHaveText(Array.from({ length: 100 }, (_, i) =>
    broadcast(i).text));
  await openLoungeAction(page, '历史记录');
  const history = page.locator('.lounge-desktop-history');
  for (const index of [0, 49, 99]) {
    await history.getByRole('textbox', { name: '搜索消息或账户' }).fill(broadcast(index).text);
    await expect(history.locator('.lounge-history-message .lounge-text')).toHaveText([broadcast(index).text]);
  }
});

test('two tabs commit once, count one unread each, and never restore a cleared broadcast', async ({ page }) => {
  const other = await page.context().newPage();
  const tabs = [page, other];
  const relays = await Promise.all(tabs.map(async tab => {
    const relay = await setupLounge(tab, true);
    await tab.goto(webURL); await relay.ready();
    return relay;
  }));
  for (const relay of relays) { relay.frame(broadcast(0)); relay.frame(broadcast(0)); }
  for (const tab of tabs) await expect(tab.locator('.lounge-nav-badge')).toHaveText('1');
  for (const relay of relays) relay.frame({ ...broadcast(0), text: '重复广播' });
  for (const tab of tabs) {
    await expect(tab.locator('.lounge-nav-badge')).toHaveText('1');
    await openGroup(tab);
    await expect(messages(tab).locator('.lounge-text')).toHaveText([broadcast(0).text]);
  }
  expect(await counts(page)).toEqual([1, 1]);
  await clearGroup(page);
  await expect(messages(other)).toHaveCount(0);
  const first = { ...broadcast(1), sentAt: new Date(Date.now() + 1000).toISOString() };
  for (const relay of relays) {
    relay.frame(broadcast(0));
    // A new delivery of the same identity can carry a later timestamp from the relay.
    relay.frame({ ...broadcast(0), sentAt: new Date(Date.now() + 500).toISOString() });
    relay.frame(first);
  }
  for (const tab of tabs) {
    await expect(messages(tab).locator('.lounge-text')).toHaveText([broadcast(1).text]);
    await tab.reload(); await openGroup(tab);
    await expect(messages(tab).locator('.lounge-text')).toHaveText([broadcast(1).text]);
  }
  expect(await counts(page)).toEqual([1, 1]);
  const missed = { ...broadcast(2), groupRetry: true, sentAt: new Date(Date.now() + 2000).toISOString() };
  // Delay the second tab's first sighting until the peer has already committed the retried frame.
  for (const [index, relay] of relays.entries()) {
    relay.frame({ ...broadcast(0), groupRetry: true, sentAt: new Date(Date.now() + 1500).toISOString() });
    relay.frame(missed);
    await expect(messages(tabs[index]).locator('.lounge-text')).toHaveText([first.text, missed.text]);
  }
  expect(await counts(page)).toEqual([2, 2]);
});

test('clearing a broadcast only excludes the same account and sender identity', async ({ page }) => {
  const other = await page.context().newPage();
  const alice = await setupLounge(page), second = await setupLounge(other);
  await page.goto('/e2e/lounge-harness.html');
  await other.goto('/e2e/lounge-harness.html?mode=remote&account=second@example.test');
  await alice.ready(); await second.ready();
  await openGroup(page); await openGroup(other);
  alice.frame(broadcast(0));
  await expect(messages(page)).toHaveCount(1);
  await expect(messages(other)).toHaveCount(0);
  await clearGroup(page);
  const retry = { ...broadcast(0), sentAt: new Date(Date.now() + 1000).toISOString() };
  second.frame(retry);
  alice.frame(retry);
  alice.frame({ ...retry, sender: { id: 'carol', account: 'carol' }, text: '同编号的另一位发送者' });
  await expect(messages(page).locator('.lounge-text')).toHaveText(['同编号的另一位发送者']);
  await expect(messages(other).locator('.lounge-text')).toHaveText([retry.text]);
  expect(await counts(page)).toEqual([2, 2]);
});

async function checkMobileRetry(page: Page) {
  const warning = page.locator('.lounge-history-warning');
  const retry = warning.getByRole('button');
  const alertBottom = await warning.getByRole('alert').evaluate(node => node.getBoundingClientRect().bottom);
  const button = await retry.evaluate(node => {
    const { top, height } = node.getBoundingClientRect();
    return { top, height };
  });
  expect(button.height).toBeGreaterThanOrEqual(44);
  expect(button.top).toBeGreaterThanOrEqual(alertBottom);
  await page.getByRole('button', { name: '返回聊天列表', exact: true }).click();
  await page.getByRole('button', { name: '群聊', exact: true }).click();
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveAttribute('aria-busy', 'true');
}

for (const mode of ['local', 'remote', 'web', 'mobile-web']) {
  test(`${mode}: aborted group writes remain retryable and are never marked saved early`, async ({ page }, info) => {
    const mobile = mode === 'mobile-web', web = mobile || mode === 'web';
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await controlWrites(page);
    const relay = await setupLounge(page, web);
    await page.goto(web ? webURL : `/e2e/lounge-harness.html?mode=${mode}`);
    await relay.ready(); await openGroup(page, mobile);
    await page.evaluate(() => { window.groupWrites.fail = true; window.groupWrites.leaveEmpty = true; });
    relay.frame(broadcast(0));
    const warning = page.locator('.lounge-history-warning');
    const retry = warning.getByRole('button');
    await expect(warning.getByRole('alert')).toContainText('部分消息可能未保存');
    await expect(retry).toHaveAttribute('aria-busy', 'false');
    await expect(messages(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.groupWrites.emptyWrites)).toBe(1);
    expect(await counts(page)).toEqual([0, 0]);
    await retry.click();
    await expect.poll(() => page.evaluate(() => window.groupWrites.aborted)).toBe(2);
    await expect(retry).toBeEnabled();
    await expect(retry).toHaveAttribute('aria-busy', 'false');
    await page.screenshot({ path: info.outputPath(`${mode}-failed.png`), animations: 'disabled' });
    await page.evaluate(() => { window.groupWrites.fail = false; window.groupWrites.hold = true; });
    await retry.click();
    await expect(retry).toBeDisabled();
    await expect(retry).toHaveAttribute('aria-busy', 'true');
    await expect(retry).toHaveText('正在重试');
    if (mobile) await checkMobileRetry(page);
    await expect(messages(page)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`${mode}-retrying.png`), animations: 'disabled' });
    await page.evaluate(() => { window.groupWrites.hold = false; });
    await expect(warning).toHaveCount(0);
    await expect(messages(page).locator('.lounge-text')).toHaveText([broadcast(0).text]);
    expect(await counts(page)).toEqual([1, 1]);
    await page.screenshot({ path: info.outputPath(`${mode}-saved.png`), animations: 'disabled' });
    await page.reload(); await openGroup(page, mobile);
    await expect(messages(page).locator('.lounge-text')).toHaveText([broadcast(0).text]);
  });
}
