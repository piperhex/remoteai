import { expect, test, type Page } from '@playwright/test';
import { HookFixture, local, start } from './webhooks-fixture';
import { button, openList, panel, shot } from './webhooks-ui';

const messages = (page: Page) => panel(page).getByRole('list', { name: '收件箱' });
const row = (page: Page, number: number) => messages(page).getByRole('button', {
  name: new RegExp('PR #' + number + '(?![0-9])'),
});

async function inspectFirstPage(page: Page, mode: string) {
  const root = panel(page);
  await expect(row(page, 42)).toBeVisible();
  await expect(root.getByText('1 / 3')).toBeVisible();
  await expect(root.getByRole('article')).toHaveCount(0);
  expect(await messages(page).getByRole('listitem').count()).toBeLessThan(25);
  await expect(row(page, 42)).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const search = root.getByPlaceholder('搜索消息或来源');
  await search.focus();
  await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await shot(page, mode + '-index');
  if (mode !== 'phone') {
    await row(page, 42).press('End');
    await expect(row(page, 91)).toBeFocused();
    await expect(row(page, 91)).toBeInViewport();
    await row(page, 91).press('Home');
    await expect(row(page, 42)).toBeFocused();
  }
}

async function browseAndSearch(page: Page, mode: string) {
  const root = panel(page);
  const search = root.getByPlaceholder('搜索消息或来源');
  await button(root, '下一页').click();
  await expect(row(page, 92)).toBeInViewport();
  await button(root, '下一页').click();
  await expect(row(page, 144)).toBeVisible();
  await expect(button(root, '下一页')).toBeDisabled();
  await shot(page, mode + '-index-last');
  await button(root, '上一页').click();
  await expect(row(page, 92)).toBeVisible();
  await search.fill('FIND-ONLY-IN-BODY');
  await expect(row(page, 144)).toBeVisible();
  await expect(root.getByText('FIND-ONLY-IN-BODY')).toHaveCount(0);
  await search.fill('');
  await expect(row(page, 42)).toBeVisible();
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test.describe('index ' + mode, () => {
    const phone = mode === 'phone';
    if (phone) test.use({ isMobile: true, hasTouch: true, viewport: { width: 393, height: 851 } });
    test('pages through headers, reuses opened bodies and always updates status', async ({ page }) => {
      const fixture = new HookFixture();
      fixture.create(local);
      fixture.receive(103);
      fixture.inboxPageSize = 60;
      fixture.messages[102].message += ' FIND-ONLY-IN-BODY';
      const reads = () => fixture.requests.filter(req => req.action === 'open');
      const pages = () => fixture.requests.filter(req => req.action === 'inboxHeaders');
      const root = panel(page);
      const refresh = button(root, '刷新');
      if (phone) {
        await start(page, mode, fixture);
        await button(page.locator('.discovery-list'), 'Webhook').tap();
      } else await openList(page, mode, fixture);
      await inspectFirstPage(page, mode);
      expect(reads()).toEqual([]);
      expect(pages().map(req => req.ids.length)).toEqual([50]);
      await browseAndSearch(page, mode);
      expect(reads()).toEqual([]);
      expect(pages().map(req => req.ids.length)).toEqual([50, 50, 3]);
      await row(page, 42).click();
      const detail = root.getByRole('article');
      await expect(detail).toContainText('网络超时');
      fixture.messages[0].handled = true;
      await refresh.click();
      await expect(button(detail, '恢复待处理')).toBeVisible();
      if (phone) await button(root, '返回列表').tap();
      await row(page, 43).click();
      await expect(detail).toContainText('PR #43');
      await expect(detail).toContainText('网络超时');
      if (phone) await button(root, '返回列表').tap();
      await row(page, 42).click();
      await expect(detail).toContainText('网络超时');
      await expect(button(detail, '恢复待处理')).toBeVisible();
      await shot(page, mode + '-index-updated');
      expect(reads().map(req => req.id)).toEqual(fixture.messages.slice(0, 2).map(row => row.id));
      expect(pages()).toHaveLength(3);
      if (phone) await button(root, '返回列表').tap();
      const syncs = fixture.refreshes;
      await button(root, '管理 Webhook').click();
      fixture.messages[0].handled = false;
      await root.getByRole('button', { name: /^收件箱/ }).click();
      await expect.poll(() => fixture.refreshes).toBeGreaterThan(syncs);
      await row(page, 42).click();
      await expect(button(detail, '标记为已处理')).toBeVisible();
      await expect(detail).toContainText('网络超时');
      if (phone) await button(root, '返回列表').tap();
      fixture.messages.unshift({ ...fixture.messages[0], id: local, title: 'New review' });
      await refresh.click();
      await expect(messages(page).getByText('New review')).toBeVisible();
      expect(pages().at(-1)?.ids).toEqual([local]);
      expect(reads()).toHaveLength(2);
    });
    for (const size of [14, phone ? 18 : 20]) for (const dark of [false, true]) {
      const variant = [mode, dark ? 'dark' : 'light', size, 'pagination'].join('-');
      test(variant + ' stays usable in a narrow inbox', async ({ page }) => {
        const fixture = new HookFixture();
        fixture.create(local);
        fixture.receive(53);
        const root = panel(page);
        if (phone) {
          await start(page, mode, fixture, size, dark);
          await button(page.locator('.discovery-list'), 'Webhook').tap();
        } else await openList(page, mode, fixture, size, dark);
        await expect(row(page, 42)).toBeVisible();
        await page.setViewportSize(phone ? { width: 320, height: 660 }
          : { width: mode === 'web' ? 912 : 840, height: 750 });
        const list = messages(page);
        const next = button(root, '下一页');
        await expect(next).toBeInViewport({ ratio: 1 });
        await expect.poll(() => list.evaluate(element => ({
          overflow: element.scrollHeight > element.clientHeight,
          fits: element.scrollWidth <= element.clientWidth + 1,
          edge: Math.abs(element.getBoundingClientRect().right
            - element.parentElement!.getBoundingClientRect().right) <= 1,
          width: getComputedStyle(element, '::-webkit-scrollbar').width,
        }))).toEqual({ overflow: true, fits: true, edge: true, width: '8px' });
        await shot(page, variant + '-overflow');
        await next.click();
        await expect(row(page, 94)).toBeInViewport();
        await expect.poll(() => list.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
        await expect(next).toBeDisabled();
        await shot(page, variant + '-fit');
        await button(root, '批量选择').click();
        await root.getByRole('checkbox', { name: '全选待处理' }).check();
        await expect(root.getByText('已选 52 条')).toBeVisible();
        await expect(button(root, '下一页')).toBeInViewport({ ratio: 1 });
        expect(await root.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await shot(page, variant + '-batch');
        expect(fixture.requests.some(req => req.action === 'open')).toBe(false);
      });
    }
  });
}

test('selects pending entries across unloaded pages without opening a body', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(local);
  fixture.receive(117);
  await openList(page, 'local', fixture);
  const root = panel(page);
  await button(root, '批量选择').click();
  await root.getByRole('checkbox', { name: '全选待处理' }).check();
  await expect(root.getByText('已选 116 条')).toBeVisible();
  const pages = () => fixture.requests.filter(req => req.action === 'inboxHeaders');
  expect(pages()).toHaveLength(1);
  await button(root, '下一页').click();
  await expect(messages(page).getByRole('checkbox').first()).toBeChecked();
  await button(root, '新建对话').click();
  await expect(page.getByRole('dialog')).toContainText('已选 116 条');
  const ids = pages().flatMap(req => req.ids);
  expect(ids).toHaveLength(117);
  expect(new Set(ids).size).toBe(117);
  expect(fixture.requests.some(req => req.action === 'open')).toBe(false);
});

test('an older host can still search previews but opening a message always requires a click', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(local);
  fixture.legacy = true;
  fixture.receive(2);
  fixture.inboxPageSize = 1;
  await openList(page, 'web', fixture);
  await expect(row(page, 42)).toBeVisible();
  await panel(page).getByPlaceholder('搜索消息或来源').fill('评审完成');
  await expect(row(page, 43)).toBeVisible();
  await expect(messages(page)).not.toContainText('评审完成');
  expect(fixture.requests.map(req => req.action)).not.toContain('open');
  await row(page, 42).click();
  await expect(panel(page).getByRole('article')).toContainText('网络超时');
  expect(fixture.requests.map(req => req.action)).not.toContain('inboxHeaders');
});
