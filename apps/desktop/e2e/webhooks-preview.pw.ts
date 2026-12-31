import { expect, test, type Page } from '@playwright/test';
import { desktopVisits } from './browser-visits';
import { HookFixture, local, remote, type Mode } from './webhooks-fixture';
import { button, open, openList, panel, shot } from './webhooks-ui';

const first = 'https://review.example.test/src/relay.rs?diff=1&context=3#L121-L134';
const second = 'https://review.example.test/actions/windows';
const draft = '已确认写入顺序，等待构建结果。';
const browser = (page: Page) => page.getByRole('dialog', { name: '内置浏览器' });
const address = (page: Page) => browser(page).getByRole('combobox', { name: '页面地址' });
const dock = (page: Page) => panel(page).getByRole('group', { name: '内置浏览器' });
const handle = (page: Page) => panel(page).getByRole('separator', { name: '拖动调整宽度' });

async function dragScrollbar(page: Page) {
  const rows = panel(page).locator('aside [aria-label="收件箱"]');
  const bounds = (await rows.boundingBox())!;
  const x = bounds.x + bounds.width - 4;
  const width = await handle(page).getAttribute('aria-valuenow');
  await page.mouse.move(x, bounds.y + 12);
  await page.mouse.down();
  await page.mouse.move(x, bounds.y + bounds.height - 4, { steps: 10 });
  await page.mouse.up();
  await expect(rows.getByRole('button').last()).toBeInViewport();
  await expect(handle(page)).toHaveAttribute('aria-valuenow', width!);
}

async function touchResize(page: Page) {
  const separator = handle(page);
  const box = (await separator.boundingBox())!;
  const width = Number(await separator.getAttribute('aria-valuenow'));
  const pointer = (offset: number) => [{ x: box.x + box.width / 2 + offset, y: box.y + box.height / 2 }];
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pointer(0) });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pointer(-42) });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(separator).toHaveAttribute('aria-valuenow', String(width - 42));
  } finally { await session.detach(); }
}

function deliveries(mode: Mode) {
  const fixture = new HookFixture();
  fixture.create(mode === 'local' ? local : remote, 'Dot 代码评审');
  fixture.receive(6);
  fixture.messages[0].title = '代码评审 · Windows 构建验证';
  fixture.messages[0].message = [
    '## 检查异步写入顺序',
    '请核对 [relay.rs L121–134](' + first + ') 中的写入顺序，确认日志已在断言前入库。',
    '另见 [Windows 构建记录](' + second + ')。',
  ].join('\n\n');
  fixture.messages[1].title = '代码评审 · 最近一次构建';
  fixture.messages[1].message = '### 构建完成\n\n检查已通过，请核对本轮结果。\n\n构建记录：' + second + '。';
  return fixture;
}

async function resize(page: Page, variant: string) {
  const separator = handle(page);
  const list = panel(page).locator('aside');
  const bounds = (await separator.boundingBox())!;
  const width = Number(await separator.getAttribute('aria-valuenow'));
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await expect(separator).toHaveCSS('cursor', 'col-resize');
  await page.mouse.down();
  await page.mouse.move(x + 92, y, { steps: 6 });
  await expect(list).toHaveCSS('width', width + 92 + 'px');
  await expect(list).toHaveAttribute('data-resizing', 'true');
  await shot(page, variant + '-drag');
  await page.mouse.up();
  await expect(page.locator('body')).not.toHaveCSS('cursor', 'col-resize');
  await button(panel(page), '管理 Webhook').click();
  await expect(list).toHaveCSS('width', width + 92 + 'px');
  await separator.press('ArrowLeft');
  await expect(list).toHaveCSS('width', width + 76 + 'px');
  await shot(page, variant + '-manage');
  await panel(page).getByRole('button', { name: /^收件箱/ }).click();
  await list.getByText('代码评审 · Windows 构建验证').click();
  await expect(list).toHaveCSS('width', width + 76 + 'px');
  await separator.press('Home');
  await expect(list).toHaveCSS('width', '240px');
  await separator.press('End');
  await expect(panel(page).getByRole('article')).toHaveCSS('width', '380px');
  await separator.dblclick();
  await expect(list).toHaveCSS('width', width + 'px');
}

async function minimize(page: Page, name: string) {
  await button(browser(page), '最小化').click();
  await expect(browser(page)).toBeHidden();
  await expect(button(dock(page), '恢复预览')).toBeVisible();
  await expect(dock(page)).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await shot(page, name);
  const box = (await dock(page).boundingBox())!;
  const region = (await panel(page).boundingBox())!;
  const help = page.locator('button[aria-controls="remote-ai-help"]');
  const launcher = await help.isVisible() ? await help.boundingBox() : null;
  expect(region.x + region.width - box.x - box.width).toBeCloseTo(launcher ? 60 : 16, 0);
  if (launcher) expect(box.x + box.width).toBeLessThan(launcher.x);
  await button(dock(page), '关闭预览').click({ trial: true });
  expect(region.y + region.height - box.y - box.height).toBeCloseTo(16, 0);
}

async function previewLinks(page: Page, variant: string, mode: Mode) {
  const root = panel(page);
  const tabs = browser(page).getByRole('tab');
  const frame = browser(page).frameLocator('iframe[data-browser-frame]').first();
  const notes = frame.getByRole('textbox', { name: '评审备注' });
  await root.getByRole('link', { name: 'relay.rs L121–134' }).click();
  await expect(address(page)).toHaveValue(first);
  await expect(tabs).toHaveCount(1);
  const firstId = await tabs.first().getAttribute('id');
  if (mode === 'web') await notes.fill(draft);
  await expect(button(browser(page), '最小化')).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(address(page)).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await shot(page, variant + '-first');
  await minimize(page, variant + '-minimized');
  await root.locator('aside').getByText('代码评审 · 最近一次构建', { exact: true }).click();
  await root.getByRole('link', { name: second }).click();
  await expect(address(page)).toHaveValue(second);
  await expect(browser(page)).toHaveCount(1);
  await expect(dock(page)).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toHaveAttribute('id', firstId!);
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  if (mode === 'web') {
    await expect(browser(page).frameLocator('iframe[data-browser-frame]').last()
      .getByRole('heading', { name: 'Windows 构建记录' })).toBeVisible();
  }
  await shot(page, variant + '-tabs');
  await tabs.first().click();
  await expect(address(page)).toHaveValue(first);
  if (mode === 'web') await expect(notes).toHaveValue(draft);
  await minimize(page, variant + '-minimized-tabs');
  await expect(dock(page)).toContainText('2');
  await button(root, '管理 Webhook').click();
  await button(dock(page), '恢复预览').click();
  await expect(address(page)).toHaveValue(first);
  await expect(tabs).toHaveCount(2);
  if (mode === 'web') {
    await expect(notes).toHaveValue(draft);
    await shot(page, variant + '-restored');
  }
  await button(browser(page), '全屏展示').click();
  await expect(browser(page)).toHaveClass(/pm-browser-fullscreen/);
  await page.keyboard.press('Escape');
  await expect(browser(page)).not.toHaveClass(/pm-browser-fullscreen/);
  await page.keyboard.press('Escape');
  await expect(browser(page)).toHaveCount(0);
  await expect(button(root, '管理 Webhook')).toHaveAttribute('aria-pressed', 'true');
}

async function checkNarrow(page: Page, variant: string, mode: Mode) {
  const root = panel(page);
  await root.getByRole('button', { name: /^收件箱/ }).click();
  await root.locator('aside').getByText('代码评审 · Windows 构建验证').click();
  await page.setViewportSize({ width: mode === 'web' ? 880 : 840, height: 730 });
  const link = root.getByRole('link', { name: 'Windows 构建记录' });
  await expect(link).toBeVisible();
  await expect.poll(() => root.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  if ((await root.boundingBox())!.width <= 740) {
    await expect(handle(page)).toHaveCount(0);
    await expect(button(root, '返回列表')).toBeVisible();
  }
  await link.click({ button: 'middle' });
  await expect(browser(page).getByRole('tab')).toHaveCount(1);
  await expect(address(page)).toHaveValue(second);
  await shot(page, variant + '-narrow');
  await minimize(page, variant + '-narrow-dock');
  await button(root, '返回列表').click();
  await button(root, '批量选择').click();
  await root.getByRole('checkbox', { name: '全选待处理' }).check();
  const action = (await button(root, '追加到对话').boundingBox())!;
  expect(action.y + action.height).toBeLessThan((await dock(page).boundingBox())!.y);
  await shot(page, variant + '-batch-dock');
  await button(root, '取消').click();
  await root.locator('aside').getByText('代码评审 · Windows 构建验证').click();
  await button(dock(page), '关闭预览').click();
  await expect(dock(page)).toHaveCount(0);
  await expect(page.locator('.pm-browser-backdrop')).toHaveCount(0);
  await link.click();
  await browser(page).locator('.pm-browser-tab').getByRole('button', { name: /^关闭 / }).click();
  await expect(page.locator('.pm-browser-backdrop')).toHaveCount(0);
  await expect(link).toBeFocused();
}

function reviewPage(source: boolean) {
  const content = source
    ? '<h1>relay.rs</h1><pre>121   let result = stream().await;\n122   log(result).await;</pre>'
      + '<label>评审备注<input /></label>'
    : '<h1>Windows 构建记录</h1><p>✓　类型检查</p><p>✓　异步写入顺序检查</p><p>✓　桌面应用构建</p>';
  return '<!doctype html><style>body{font:15px/1.75 system-ui;color:#202c3c;background:#f7f9fc}'
    + 'main{max-width:700px;margin:7vh auto;padding:2em;background:white;border:1px solid #dbe2e9;border-radius:12px}'
    + 'h1{font-size:1.6em}small{color:#53708e}p{color:#11875c;border-bottom:1px solid #ebeff4;padding:8px 0}'
    + 'pre{padding:1em;background:#edf3f9}input{display:block;width:95%;padding:10px;font:inherit}</style>'
    + '<main><small>代码评审　 /　PR #42</small>' + content + '</main>';
}

for (const mode of ['local', 'remote', 'web'] as const) for (const dark of [false, true]) {
  const variant = mode + (dark ? '-preview-dark-20' : '-preview-light-14');
  test(variant + ' resizes both lists and keeps one browser across messages and minimization', async ({ page }) => {
    const fixture = deliveries(mode);
    const requests: string[] = [];
    await page.route('https://review.example.test/**', route => {
      if (!route.request().isNavigationRequest()) return route.abort();
      requests.push(route.request().url());
      const source = route.request().url() === first.split('#')[0];
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: reviewPage(source) });
    });
    await open(page, mode, fixture, dark ? 20 : 14, dark);
    const visits = mode === 'web' ? requests : await desktopVisits(page);
    await resize(page, variant);
    expect(visits).toEqual([]);
    await previewLinks(page, variant, mode);
    expect(visits).toEqual([mode === 'web' ? first.split('#')[0] : first, second]);
    await checkNarrow(page, variant, mode);
    expect(page.context().pages()).toHaveLength(1);
    expect(fixture.openedUrls).toEqual([]);
  });
}

test.describe('Webhook divider', () => {
  test.use({ hasTouch: true });
  for (const mode of ['local', 'remote', 'web'] as const) {
    test(mode + ' separates scrollbar dragging from touch resizing and restores width after a narrow layout',
      async ({ page }) => {
        const fixture = deliveries(mode);
        fixture.receive(40);
        await openList(page, mode, fixture, 20, true);
        await expect(panel(page).getByRole('listitem').first()).toHaveAttribute('aria-setsize', '40');
        const root = panel(page);
        const list = root.locator('aside');
        await dragScrollbar(page);
        await touchResize(page);
        await handle(page).press('End');
        const wide = await handle(page).getAttribute('aria-valuenow');
        await page.setViewportSize({ width: mode === 'web' ? 880 : 840, height: 730 });
        await expect(handle(page)).toHaveCount(0);
        await expect.poll(() => list.evaluate(el => el.offsetWidth === el.parentElement!.clientWidth)).toBe(true);
        await expect.poll(() => root.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await list.getByRole('button').last().click();
        await button(root, '返回列表').click();
        await page.setViewportSize({ width: 1410, height: 900 });
        await expect(handle(page)).toHaveAttribute('aria-valuenow', wide!);
      });
  }
});
