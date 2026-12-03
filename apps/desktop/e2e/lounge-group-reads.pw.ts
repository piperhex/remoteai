import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { openReadGroup, foreground } from './lounge-group-read-support';

// Keep the actual scrollbar visible in headless screenshots of the reader list.
test.use({ launchOptions: testBrowserLaunchOptions({ ignoreDefaultArgs: ['--hide-scrollbars'] }) });

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  test(`${mode}: only administrators see unique group readers and can open their names`, async ({ page }) => {
    const relay = await openReadGroup(page, mode);
    await page.getByRole('textbox', { name: '消息', exact: true }).fill('请大家查看这条群聊通知。');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => relay.sent.length).toBe(1);
    const id = relay.sent[0].id;
    const grant = 'administrator-message-capability';
    relay.frame({ type: 'accepted', id, sentAt: new Date().toISOString(), groupReceipt: grant });
    const panel = page.getByRole('region', { name: '已读成员', exact: true });
    await verifyEmptyReaderList(page, mode, panel);
    for (const reader of [{ id: 'bob', account: 'bob', nickname: '小波' },
      { id: 'bob', account: 'bob', nickname: '小波' }, { id: 'carol', account: 'carol', nickname: '小陈' }]) {
      relay.frame({ type: 'group-read', id, from: reader.id, to: 'alice', reader, groupReceipt: grant });
    }
    await expect(page.getByRole('button', { name: '2 人已读', exact: true })).toBeVisible();
    await expect(page.locator('.adm-toast-main')).toBeHidden();
    await page.screenshot({ path: `../../.codex-tmp/group-read-count-${mode}.png`, animations: 'disabled' });
    await page.getByRole('button', { name: '2 人已读', exact: true }).click();
    await expect(panel.getByText('已读成员', { exact: true })).toHaveCount(0);
    await expect(panel.getByRole('strong').filter({ hasText: /^小波$/ })).toBeVisible();
    await expect(panel.getByRole('strong').filter({ hasText: /^小陈$/ })).toBeVisible();
    await expect(panel.getByRole('listitem')).toHaveCount(2);
    addMoreReaders(relay, id, grant);
    const count = page.getByRole('button', { name: '10 人已读', exact: true });
    await verifyScrollableReaderList(panel, count, mode);
    await count.click();
    relay.policy(false);
    await expect(panel).toBeHidden();
    await expect(page.locator('.lounge-group-read-count')).toHaveCount(0);
    await page.getByRole('textbox', { name: '消息', exact: true }).fill('普通用户的群聊消息');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => relay.sent.length).toBe(2);
    relay.acceptGroup(1);
    await expect(page.getByRole('log').getByText('普通用户的群聊消息', { exact: true })).toBeVisible();
    await expect(page.locator('.lounge-group-read-count')).toHaveCount(0);
    relay.policy(true);
    await expect(count).toBeVisible();
    await expect(panel).toBeHidden();
  });

  test(`${mode}: group reads require a foreground message inside the viewport`, async ({ page }) => {
    const relay = await openReadGroup(page, mode);
    relay.policy(false);
    await foreground(page, false);
    const id = 'visible-administrator-message';
    const groupReceipt = 'visible-message-capability';
    relay.frame({ type: 'message', id, sender: { id: 'manager', account: 'manager', moderator: true },
      text: '实际看到这条通知后才算已读', images: [], groupReceipt, sentAt: new Date().toISOString() });
    for (let index = 0; index < 12; index++) relay.push(`后续消息 ${index}\n${'聊天记录\n'.repeat(8)}`);
    await expect(page.getByText('后续消息 11', { exact: false })).toBeVisible();
    await page.waitForTimeout(650);
    expect(relay.groupReadFrames).toEqual([]);
    await foreground(page, true);
    await page.waitForTimeout(650);
    expect(relay.groupReadFrames).toEqual([]);
    await page.getByText('实际看到这条通知后才算已读', { exact: true }).scrollIntoViewIfNeeded();
    await expect.poll(() => relay.groupReadFrames.map(frame => frame.id)).toEqual([id]);
    relay.frame({ type: 'group-read-confirm', id, from: 'manager', to: 'alice', groupReceipt });
    await expect(page.locator('.lounge-group-read-count')).toHaveCount(0);
    await page.screenshot({ path: `../../.codex-tmp/group-read-visible-${mode}.png` });
  });
}

function addMoreReaders(relay: Awaited<ReturnType<typeof openReadGroup>>, id: string, groupReceipt: string) {
  for (const [i, nickname] of ['阿宁', '思远', '小林', '阿禾', '小齐', '周扬', '小夏', '陈晨'].entries()) {
    const reader = { id: `member-${i}`, account: `member-${i}`, nickname };
    relay.frame({ type: 'group-read', id, from: reader.id, to: 'alice', reader, groupReceipt });
  }
}

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  test(`${mode}: narrow dark reader list follows the enlarged global font`, async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 740 });
    await page.addInitScript(() => {
      localStorage.setItem('codex-switch:global-font-size', '20');
      localStorage.setItem('codex-switch.web.theme.v1', 'dark');
    });
    const relay = await openReadGroup(page, mode);
    if (mode === 'local' || mode === 'remote') await page.evaluate(() => window.loungeFixture.setTheme('dark'));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('textbox', { name: '消息', exact: true }).fill('请查看这条群聊通知。');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => relay.sent.length).toBe(1);
    const id = relay.sent[0].id;
    const groupReceipt = 'enlarged-administrator-message';
    relay.frame({ type: 'accepted', id, sentAt: new Date().toISOString(), groupReceipt });
    relay.frame({ type: 'group-read', id, from: 'bob', to: 'alice', groupReceipt,
      reader: { id: 'bob', account: 'long.account.name', nickname: '这是一位昵称较长的已读成员，用于检查换行' } });
    const count = page.getByRole('button', { name: '1 人已读', exact: true });
    await expect(count).toBeVisible();
    expect(await count.evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThan(12);
    await expect(page.locator('.adm-toast-main')).toBeHidden();
    await page.screenshot({ path: `../../.codex-tmp/group-read-dark-font20-${mode}.png`, animations: 'disabled' });
    await count.click();
    const panel = page.getByRole('region', { name: '已读成员', exact: true });
    await expect(panel.getByRole('listitem')).toHaveCount(1);
    expect(await panel.getByRole('list')
      .evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    addMoreReaders(relay, id, groupReceipt);
    await expect(panel.getByRole('listitem')).toHaveCount(9);
    await expectAnchoredList(panel, page.getByRole('button', { name: '9 人已读', exact: true }));
    await expectReaderScrollbar(panel.getByRole('list'));
    await page.screenshot({ path: `../../.codex-tmp/group-read-members-dark-font20-${mode}.png`,
      animations: 'disabled' });
  });
}

async function verifyEmptyReaderList(page: Page, mode: string, panel: Locator) {
  await expect(page.getByRole('button', { name: '0 人已读', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '0 人已读', exact: true }).click();
  await expect(page.getByText('暂时还没有人已读', { exact: true })).toBeVisible();
  if (mode === 'local') {
    await page.evaluate(() => window.loungeFixture.setLanguage('en'));
    await expect(page.getByText('No one has read this message yet.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '0 read', exact: true })).toBeVisible();
    await page.evaluate(() => window.loungeFixture.setLanguage('zh'));
  }
  const emptyCount = page.getByRole('button', { name: '0 人已读', exact: true });
  await expect(emptyCount).toHaveAttribute('aria-expanded', 'true');
  await emptyCount.click();
  await expect(panel).toBeHidden();
  await emptyCount.press('Enter');
  await expect(panel).toBeVisible();
  await emptyCount.press('Escape');
  await expect(panel).toBeHidden();
}

async function verifyScrollableReaderList(panel: Locator, count: Locator, mode: string) {
  const page = panel.page();
  const list = panel.getByRole('list');
  await expect(list.getByRole('listitem')).toHaveCount(10);
  await expect(page.locator('.ant-modal-mask:visible')).toHaveCount(0);
  await expectAnchoredList(panel, count);
  await expectReaderScrollbar(list);
  await page.screenshot({ path: `../../.codex-tmp/group-read-members-${mode}.png`, animations: 'disabled' });
  await count.press('Tab');
  await expect(list).toBeFocused();
  await list.press('End');
  await expect(list.getByRole('strong').filter({ hasText: /^陈晨$/ })).toBeInViewport();
  await list.press('Escape');
  await expect(count).toBeFocused();
  await expect(panel).toBeHidden();
  await count.click();
  await page.getByRole('textbox', { name: '消息', exact: true }).click();
  await expect(panel).toBeHidden();
}

async function expectReaderScrollbar(list: Locator) {
  expect(await list.evaluate(node => {
    const style = (part: string) => getComputedStyle(node, `::-webkit-scrollbar${part}`);
    return {
      scrolls: node.scrollHeight > node.clientHeight,
      atEdge: Math.abs(node.getBoundingClientRect().right
        - node.closest('.ant-popover-inner')!.getBoundingClientRect().right) <= 1,
      width: style('').width, track: style('-track').backgroundColor, button: style('-button').display,
      thumbBorder: style('-thumb').borderLeftWidth, thumbRadius: style('-thumb').borderTopLeftRadius,
      scrollbarColor: getComputedStyle(node).scrollbarColor,
    };
  })).toEqual({ scrolls: true, atEdge: true, width: '8px', track: 'rgba(0, 0, 0, 0)', button: 'none',
    thumbBorder: '2px', thumbRadius: '999px', scrollbarColor: 'auto' });
}

async function expectAnchoredList(panel: Locator, trigger: Locator) {
  const popover = panel.page().locator('.lounge-group-read-popover:visible');
  await expect(popover).not.toHaveClass(/zoom-big-(appear|enter|leave)/);
  await expect(popover).toHaveCSS('opacity', '1');
  await expect(async () => {
    const bounds = await panel.boundingBox();
    const anchor = await trigger.boundingBox();
    if (!bounds || !anchor) throw new Error('Missing reader list or trigger');
    const gap = Math.max(anchor.y - bounds.y - bounds.height, bounds.y - anchor.y - anchor.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(20);
    const center = anchor.x + anchor.width / 2;
    expect(center).toBeGreaterThanOrEqual(bounds.x);
    expect(center).toBeLessThanOrEqual(bounds.x + bounds.width);
  }).toPass({ timeout: 5000 });
}
