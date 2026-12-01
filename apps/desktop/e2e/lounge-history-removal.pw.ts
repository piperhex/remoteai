import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setupLounge } from './lounge-support';
import { openLoungeAction } from './lounge-mobile-actions';
import type { LoungeSyncBroker as Broker } from '../../../shared/lounge/testing/syncBroker';

const { LoungeSyncBroker } = createRequire(import.meta.url)('../../../shared/lounge/testing/syncBroker') as
  typeof import('../../../shared/lounge/testing/syncBroker');
const webURL = 'http://127.0.0.1:1506/web/';
const panel = (page: Page) => page.locator('.lounge-desktop-history');
const historyMessage = (page: Page, text: string) => panel(page).locator('.lounge-history-message').filter({ hasText: text });
const darkTheme = (page: Page) => page.evaluate(() => {
  if (window.loungeFixture) window.loungeFixture.setTheme('dark');
  else window.dispatchEvent(new StorageEvent('storage', { key: 'codex-switch.web.theme.v1', newValue: 'dark' }));
});

async function open(page: Page, mode: string, broker?: Broker) {
  const web = mode === 'web' || mode === 'mobile';
  const relay = await setupLounge(page, web);
  if (broker) {
    relay.enableDeviceSync();
    // Browser fixtures keep real encryption while replacing the native IPC transport adapter.
    if (!web) await page.route('**/src/remoteChat/sessionCipher.ts*', route => route.fulfill({
      contentType: 'application/javascript', body: 'export const desktopSessionCrypto = {};',
    }));
    await page.routeWebSocket('**/device-chat', route => {
      const client = broker.attach({ send: data => route.send(typeof data === 'string' ? data : Buffer.from(data)),
        close: () => route.close({ code: 1001 }) });
      route.onMessage(client.receive); route.onClose(client.disconnect);
    });
    await page.addInitScript(() => Object.defineProperty(window, 'RTCPeerConnection',
      { value: class { constructor() { throw new Error('No ICE in relay fixture'); } } }));
  }
  await page.goto(web ? webURL : `/e2e/lounge-harness.html?mode=${mode}`);
  await relay.ready();
  if (mode === 'mobile') {
    await page.getByRole('tab', { name: '发现', exact: true }).click();
    await page.locator('.discovery-lounge').click();
    await page.getByRole('button', { name: '群聊', exact: true }).click();
  } else await page.getByRole('button', { name: '在线交流', exact: true }).click();
  return relay;
}

async function select(page: Page, text: string) {
  const row = panel(page).getByRole('checkbox').filter({ hasText: text });
  await row.click({ position: { x: 200, y: 48 } });
  await expect(row).toBeChecked();
}

for (const mode of ['local', 'remote', 'web']) for (const enlarged of [false, true]) {
  test(`${mode}: ${enlarged ? 'enlarged narrow dark' : 'default wide light'} history deletion`, async ({ page }) => {
    const width = enlarged ? 880 : 1440;
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(value => localStorage.setItem('codex-switch:global-font-size', String(value)), enlarged ? 20 : 14);
    const relay = await open(page, mode);
    if (enlarged) await darkTheme(page);
    for (const text of ['删除第一条', '保留这一条', '删除第三条']) relay.push(text);
    await expect(page.locator('.lounge-message')).toHaveCount(3);
    await openLoungeAction(page, '历史记录');
    await expect(panel(page).locator('.lounge-history-message')).toHaveCount(3);
    await panel(page).getByRole('button', { name: /^多\s*选$/ }).click();
    await select(page, '删除第一条'); await select(page, '删除第三条');
    const first = panel(page).getByRole('checkbox').filter({ hasText: '删除第一条' });
    await first.click({ position: { x: 8, y: 20 } });
    await expect(first).not.toBeChecked();
    await first.press('Space');
    await expect(first).toBeChecked();
    await first.click({ button: 'right', position: { x: 8, y: 20 } });
    await expect(first).toBeChecked();
    await expect(panel(page)).toContainText('已选 2 条');
    const search = panel(page).getByRole('textbox', { name: '搜索消息或账户' });
    await search.fill('保留');
    await expect(panel(page).locator('.lounge-history-message')).toHaveCount(1);
    await expect(panel(page)).toContainText('已选 2 条');
    await search.fill('');
    await expect(panel(page).locator('.lounge-history-message')).toHaveCount(3);
    const prefix = fileURLToPath(new URL(`../../../.codex-tmp/lounge-history-removal/`
      + `${mode}-${width}-${enlarged ? '20-dark' : '14-light'}`, import.meta.url));
    await page.screenshot({ path: `${prefix}-selection.png`, animations: 'disabled' });
    await panel(page).getByRole('button', { name: '删除所选', exact: true }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: '删除所选记录？' });
    await confirm.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(panel(page).locator('.lounge-history-message')).toHaveCount(3);
    await panel(page).getByRole('button', { name: '删除所选', exact: true }).click();
    await confirm.getByRole('button', { name: '删除所选', exact: true }).click();
    await expect(panel(page).locator('.lounge-history-message')).toHaveCount(1);
    await expect(panel(page)).toContainText('保留这一条');
    await page.reload();
    if (enlarged) await darkTheme(page);
    await page.getByRole('button', { name: '在线交流', exact: true }).click();
    await openLoungeAction(page, '历史记录');
    await expect(panel(page).locator('.lounge-history-message')).toHaveCount(1);
    await panel(page).getByRole('button', { name: '清空历史记录', exact: true }).click();
    const clear = page.getByRole('dialog').filter({ hasText: '清空当前会话的历史记录？' });
    await expect(clear).toBeVisible();
    await expect(clear).not.toHaveClass(/zoom-(enter|appear)/);
    await expect(clear).toHaveCSS('opacity', '1');
    await page.screenshot({ path: `${prefix}-clear-confirm.png`, animations: 'disabled' });
    await clear.getByRole('button', { name: '清空历史记录', exact: true }).click();
    await expect(panel(page)).toContainText('暂时没有聊天记录');
    await expect(clear).toBeHidden();
    await page.screenshot({ path: `${prefix}-empty.png`, animations: 'disabled' });
    relay.push('清空后收到的新消息');
    await expect(panel(page).getByText('清空后收到的新消息', { exact: true })).toBeVisible();
    expect(await panel(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

test('selective deletion and clearing propagate to connected and reconnecting devices without restoring stale records',
  async ({ page, browser }) => {
    const broker = new LoungeSyncBroker();
    const second = await browser.newContext(), offline = await browser.newContext();
    try {
      const source = await open(page, 'local', broker);
      for (const text of ['同步删除一', '同步保留二', '同步删除三']) source.push(text);
      const remote = await second.newPage(), web = await offline.newPage();
      await open(remote, 'remote', broker); await open(web, 'web', broker);
      await expect(remote.locator('.lounge-message')).toHaveCount(3, { timeout: 30_000 });
      await expect(web.locator('.lounge-message')).toHaveCount(3, { timeout: 30_000 });
      await web.goto('about:blank');
      await openLoungeAction(page, '历史记录');
      await openLoungeAction(remote, '历史记录');
      await panel(page).getByRole('button', { name: /^多\s*选$/ }).click();
      await select(page, '同步删除一'); await select(page, '同步删除三');
      await panel(page).getByRole('button', { name: '删除所选', exact: true }).click();
      await page.getByRole('dialog').filter({ hasText: '删除所选记录？' })
        .getByRole('button', { name: '删除所选', exact: true }).click();
      await expect(panel(remote).locator('.lounge-history-message')).toHaveCount(1);
      await expect(panel(remote)).toContainText('同步保留二');
      await web.goto(webURL);
      await web.getByRole('button', { name: '在线交流', exact: true }).click();
      await expect(web.locator('.lounge-message')).toHaveCount(1, { timeout: 30_000 });
      await openLoungeAction(web, '历史记录');
      await panel(remote).getByRole('button', { name: '清空历史记录', exact: true }).click();
      await remote.getByRole('dialog').filter({ hasText: '清空当前会话的历史记录？' })
        .getByRole('button', { name: '清空历史记录', exact: true }).click();
      await expect(panel(page)).toContainText('暂时没有聊天记录');
      await expect(panel(web)).toContainText('暂时没有聊天记录');
      source.push('清空后多端仍能接收');
      await expect(panel(web).getByText('清空后多端仍能接收', { exact: true })).toBeVisible();
    } finally { await second.close(); await offline.close(); broker.disconnectAll(); }
  });

test.describe('mobile history touch selection', () => {
  test.use({ isMobile: true, hasTouch: true });
  for (const enlarged of [false, true]) test(`mobile web: ${enlarged ? 'enlarged dark' : 'default light'}`, async ({ page }) => {
    const width = enlarged ? 430 : 390;
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(value => {
      localStorage.setItem('codex-switch:global-font-size', String(value));
      localStorage.setItem('codex-switch.web.theme.v1', value === 14 ? 'light' : 'dark');
    }, enlarged ? 20 : 14);
    const relay = await open(page, 'mobile');
    relay.push('轻触整行选择'); relay.push('保留的手机消息');
    await expect(page.locator('.lounge-message')).toHaveCount(2);
    await openLoungeAction(page, '历史记录');
    const history = page.locator('.lounge-history-screen');
    await history.getByRole('button', { name: /^多\s*选$/ }).tap();
    const row = history.getByRole('checkbox').filter({ hasText: '轻触整行选择' });
    // Child content is inert in selection mode: use actual touch coordinates over text, avatar and blank space.
    for (const selector of ['.lounge-text', '.lounge-avatar', '.lounge-history-checkbox']) {
      const bounds = await row.locator(selector).boundingBox();
      if (!bounds) throw new Error(`Missing touch target: ${selector}`);
      const wasChecked = await row.getAttribute('aria-checked') === 'true';
      await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await expect(row).toHaveAttribute('aria-checked', String(!wasChecked));
    }
    const bounds = await row.boundingBox();
    if (!bounds) throw new Error('Missing message row');
    await page.touchscreen.tap(bounds.x + bounds.width - 3, bounds.y + 15);
    await expect(row).not.toBeChecked();
    await row.tap({ position: { x: 90, y: 30 } });
    await expect(row).toBeChecked();
    const prefix = fileURLToPath(new URL(`../../../.codex-tmp/lounge-history-removal/`
      + `mobile-web-${width}-${enlarged ? '20-dark' : '14-light'}`, import.meta.url));
    await page.screenshot({ path: `${prefix}-selection.png`, animations: 'disabled' });
    await history.getByRole('button', { name: '删除所选', exact: true }).tap();
    await page.getByRole('dialog').filter({ hasText: '删除所选记录？' })
      .getByRole('button', { name: '删除所选', exact: true }).tap();
    await expect(history.locator('.lounge-history-message')).toHaveCount(1);
    await history.getByRole('button', { name: '清空历史记录', exact: true }).tap();
    const confirm = page.getByRole('dialog').filter({ hasText: '清空当前会话的历史记录？' });
    await expect(confirm).toBeVisible();
    await expect(confirm).not.toHaveClass(/zoom-(enter|appear)/);
    await expect(confirm).toHaveCSS('opacity', '1');
    await page.screenshot({ path: `${prefix}-clear-confirm.png`, animations: 'disabled' });
    await confirm.getByRole('button', { name: '清空历史记录', exact: true }).tap();
    await expect(history).toContainText('暂时没有聊天记录');
    await expect(confirm).toBeHidden();
    await page.screenshot({ path: `${prefix}-empty.png`, animations: 'disabled' });
    expect(await history.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
});
