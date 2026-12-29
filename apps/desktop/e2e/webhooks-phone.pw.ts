import { expect, test, type Page } from '@playwright/test';
import { HookFixture, local, remote, start } from './webhooks-fixture';
import { button, checkFormScrollbar, computerSelect, dialog, panel, shot } from './webhooks-ui';

test.use({ isMobile: true, hasTouch: true, viewport: { width: 393, height: 851 } });
test.beforeEach(({ page }) => { page.setDefaultNavigationTimeout(90_000); });

const card = (page: Page) => button(page.locator('.discovery-list'), 'Webhook');
const body = (page: Page) => panel(page).getByRole('article');
const row = (page: Page, number: number) => panel(page).getByRole('button', {
  name: new RegExp('PR #' + number + '(?![0-9])'),
});

async function enter(page: Page, fixture: HookFixture, variant = { size: 14, dark: false }) {
  await start(page, 'phone', fixture, variant.size, variant.dark);
  await card(page).scrollIntoViewIfNeeded();
  await card(page).tap();
  await expect(panel(page)).toBeVisible({ timeout: 25_000 });
}

for (const dark of [false, true]) for (const size of [14, 18]) {
  test('phone inbox and touch navigation ' + (dark ? 'dark ' : 'light ') + size, async ({ page }) => {
    const name = 'phone-' + (dark ? 'dark-' : 'light-') + size;
    const fixture = new HookFixture();
    fixture.create(remote, 'Dot', 'D:\\Projects\\reviews');
    fixture.receive(3);
    await start(page, 'phone', fixture, size, dark);
    await expect(card(page)).toHaveAttribute('aria-description', '2');
    await card(page).scrollIntoViewIfNeeded();
    await shot(page, name + '-discovery');
    await card(page).tap();
    const root = panel(page);
    await expect(row(page, 42)).toBeVisible({ timeout: 25_000 });
    expect(await root.locator('div[aria-label="收件箱"]').evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
    await expect(body(page)).toHaveCount(0);
    expect(fixture.requests.some(request => request.action === 'open')).toBe(false);
    await shot(page, name + '-inbox');
    await root.getByText('待处理', { exact: true }).tap();
    await expect(row(page, 44)).toHaveCount(0);
    await row(page, 42).tap();
    await expect(body(page)).toContainText('保存前需要检查名称');
    await expect(root.getByPlaceholder('搜索消息或来源')).toBeHidden();
    await shot(page, name + '-message');
    await button(body(page), '标记为已处理').tap();
    await expect(button(body(page), '恢复待处理')).toBeVisible();
    await button(root, '返回列表').tap();
    await expect(row(page, 42)).toHaveCount(0);
    await expect(row(page, 43)).toBeVisible();
    await button(root, '返回发现').tap();
    await expect(card(page)).toHaveAttribute('aria-description', '1');
    fixture.receive(35);
    await expect.poll(() => !!fixture.pushWeb).toBe(true);
    fixture.pushWeb!('webhook-changed');
    await expect(card(page)).toHaveAttribute('aria-description', '34');
    await card(page).tap();
    await page.setViewportSize({ width: 320, height: 604 });
    const rows = root.locator('div[aria-label="收件箱"]');
    await expect(rows).toBeVisible();
    expect(await rows.evaluate(element => [element.scrollHeight > element.clientHeight,
      element.getBoundingClientRect().right, getComputedStyle(element, '::-webkit-scrollbar').width]))
      .toEqual([true, 320, '8px']);
    await rows.hover();
    await page.mouse.wheel(0, 8000);
    await expect(row(page, 76)).toBeInViewport();
    await shot(page, name + '-narrow-end');
    await button(root, '管理 Webhook').tap();
    await root.getByRole('button', { name: /Dot/ }).tap();
    await expect(body(page)).toContainText('Webhook 地址');
    expect(await body(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await shot(page, name + '-settings');
    await button(root, '设置电脑和项目').tap();
    await expect(dialog(page)).toContainText('默认项目');
    await checkFormScrollbar(page);
    await shot(page, name + '-edit');
    await button(dialog(page), '取消').tap();
    await button(root, '返回列表').tap();
    await button(root, '创建 Webhook').tap();
    await dialog(page).getByPlaceholder('例如 Dot 代码评审').fill('Review');
    await shot(page, name + '-create');
  });
}

test('phone handles setup, copy, rotation and deletion only after confirmation', async ({ page, context }) => {
  const fixture = new HookFixture();
  await context.grantPermissions(['clipboard-write', 'clipboard-read']);
  await enter(page, fixture);
  const root = panel(page);
  await expect(root).toContainText('接收其他应用的消息');
  await shot(page, 'phone-empty');
  await button(root, '创建 Webhook').tap();
  const form = dialog(page);
  const input = form.getByPlaceholder('例如 Dot 代码评审');
  await input.fill('Review');
  const caret = (node: Element) => getComputedStyle(node).caretColor;
  expect(await input.evaluate(caret)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await button(form, '创建 Webhook').evaluate(caret)).toBe('rgba(0, 0, 0, 0)');
  await page.getByRole('tab', { name: '账号', exact: true }).tap();
  await expect(form).toBeHidden();
  await page.getByRole('tab', { name: '发现', exact: true }).tap();
  await expect(input).toHaveValue('Review');
  await input.focus();
  await shot(page, 'phone-create');
  await button(form, '创建 Webhook').tap();
  await expect(form).toContainText('请立即复制');
  await button(form, '复制密钥').tap();
  await expect(form.getByRole('button', { name: '已复制' })).toBeVisible();
  await button(form, '我已保存').tap();
  await expect(body(page)).toContainText('由调用方指定');
  await shot(page, 'phone-hook');
  await button(body(page), '停用').tap();
  await expect(button(body(page), '启用')).toBeEnabled();
  await button(body(page), '重置密钥').tap();
  await button(form, '取消').tap();
  expect(fixture.requests.some(request => request.action === 'rotate')).toBe(false);
  await button(body(page), '重置密钥').tap();
  await button(form, '重置密钥').tap();
  await expect(form).toContainText('密钥已重置');
  await button(form, '我已保存').tap();
  await button(body(page), '删除').tap();
  await expect(form).toContainText('已收到的消息会保留');
  await button(form, '删除').tap();
  await expect(root).toContainText('接收其他应用的消息');
});

test('phone forwards to the chosen computer, preserving the open message across tabs', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(remote);
  fixture.receive();
  await enter(page, fixture);
  await row(page, 42).tap();
  await expect(body(page)).toContainText('保存前需要检查名称');
  await page.getByRole('tab', { name: '账号', exact: true }).tap();
  await page.getByRole('tab', { name: '发现', exact: true }).tap();
  await expect(body(page)).toContainText('保存前需要检查名称');
  await button(body(page), '追加到对话').tap();
  await computerSelect(page).tap();
  await page.getByRole('option').filter({ hasText: 'Studio PC' }).tap();
  await dialog(page).getByRole('button', { name: /更新使用指南/ }).tap();
  await dialog(page).getByRole('textbox', { name: '消息内容' }).fill('请核对这次评审。');
  await shot(page, 'phone-forward');
  expect(fixture.requests.filter(request => request.action === 'forwardTo')).toHaveLength(0);
  await button(dialog(page), '确认发送').tap();
  await expect(body(page)).toContainText('已发送到对话');
  expect(fixture.requests.filter(request => request.action === 'forwardTo')).toEqual([{
    action: 'forwardTo', id: fixture.messages[0].id, deviceId: local, cwd: '',
    threadId: 'local-1', message: '请核对这次评审。',
  }]);
  await shot(page, 'phone-sent');
});

test('phone opens a new delivery from a notification without sending or opening it automatically', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(remote);
  await start(page, 'phone', fixture);
  await expect(card(page)).toBeVisible();
  await expect.poll(() => !!fixture.pushWeb).toBe(true);
  fixture.receive();
  fixture.pushWeb!('webhook-message');
  const notice = button(page, '查看收件箱');
  await expect(notice).toBeVisible();
  await expect(card(page)).toHaveAttribute('aria-description', '1');
  await shot(page, 'phone-notice');
  await notice.tap();
  await expect(row(page, 42)).toBeVisible({ timeout: 25_000 });
  await expect(notice).toHaveCount(0);
  expect(fixture.requests.map(request => request.action)).not.toContain('open');
  expect(fixture.requests.some(request => request.action.startsWith('forward'))).toBe(false);
});

test('phone previews links in the browser and returns to the same message', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(remote);
  fixture.receive();
  const url = 'https://review.example.test/report';
  fixture.messages[0].message += '\n\n[查看评审报告](' + url + ')';
  await page.route(url, async route => {
    expect(await route.request().headerValue('authorization')).toBeNull();
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>评审报告正文</h1>' });
  });
  await enter(page, fixture);
  await row(page, 42).tap();
  const link = body(page).getByRole('link', { name: '查看评审报告' });
  await link.tap();
  const browser = page.locator('.browser-main-page');
  await expect(browser.getByLabel('页面地址', { exact: true })).toHaveValue(url);
  await expect(browser.frameLocator('iframe').first().getByText('评审报告正文')).toBeVisible();
  await shot(page, 'phone-browser');
  const edge = await browser.locator('.browser-gesture-left').boundingBox();
  expect(edge).not.toBeNull();
  const cdp = await page.context().newCDPSession(page);
  try {
    const touch = (x: number) => [{ x: edge!.x + x, y: edge!.y + 150 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(2) });
    for (const x of [27, 52, 77, 102, 127]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(x) });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await cdp.detach(); }
  await expect(link).toBeVisible();
  expect(page.context().pages()).toHaveLength(1);
});

test('phone shows the older-server fallback and can recover without leaving the page', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.status = 404;
  await enter(page, fixture);
  await expect(panel(page)).toContainText('此服务器尚不支持 Webhook');
  await shot(page, 'phone-unsupported');
  fixture.status = 200;
  await button(panel(page), '刷新').tap();
  await expect(panel(page)).toContainText('接收其他应用的消息');
  await button(panel(page), '返回发现').tap();
  await expect(card(page)).toBeVisible();
});
