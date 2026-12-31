import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { setupLounge, pixel } from './lounge-support';
const webURL = process.env.LOUNGE_TEST_WEB_URL ?? 'http://127.0.0.1:1486/web/';
const screenshot = { animations: 'disabled', caret: 'initial' } as const;
test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function hold(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await target.click({ trial: true });
  const bounds = (await target.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
    { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
  ] });
  await page.waitForTimeout(750);
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await session.detach();
}

async function verifyCompactOwnMenu(page: Page, width: number) {
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('🥺');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  const bubble = page.locator('.lounge-message.is-own .lounge-bubble').last();
  await hold(page, bubble);
  const menu = page.getByRole('menu', { name: '消息操作' });
  await expect(menu.getByRole('menuitem')).toHaveText(['复制', '引用回复', '引用到 Agent Hub']);
  const bounds = (await menu.boundingBox())!;
  expect(bounds.width).toBe(252);
  expect(bounds.height).toBeLessThan(90);
  await page.screenshot({ ...screenshot, path: `../../.codex-tmp/lounge-menu-compact/web-own-menu-${width}.png` });
  await page.keyboard.press('Escape');
  await bubble.click({ button: 'right' });
  await expect(menu.getByRole('menuitem')).toHaveText(['复制', '引用回复', '引用到 Agent Hub']);
  await menu.getByRole('menuitem', { name: '复制', exact: true }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied-text'))).toBe('🥺');
}

for (const width of [320, 390]) {
  test(`mobile gestures ${width}: avatar mentions and anchored message actions`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const relay = await setupLounge(page, true);
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text: string) => sessionStorage.setItem('copied-text', text),
      write: async (items: ClipboardItem[]) => {
        const image = await items[0].getType('image/png');
        sessionStorage.setItem('copied-image', `${image.type}:${image.size}`);
      },
    } }));
    await page.goto(webURL); await relay.ready();
    await page.getByRole('tab', { name: '发现', exact: true }).click();
    await page.locator('.discovery-lounge').click();
    await page.getByRole('button', { name: '群聊', exact: true }).click();
    relay.push('长按消息操作');
    const row = page.locator('.lounge-message').filter({ hasText: '长按消息操作' });
    const avatar = row.locator('.lounge-avatar');
    const input = page.getByRole('textbox', { name: '消息', exact: true });
    await input.fill('前后');
    await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(1, 1));
    await hold(page, avatar);
    await expect(input).toHaveValue('前@bob 后');
    await expect(input).toBeFocused();
    await expect(page.getByRole('heading', { name: '个人资料', exact: true })).toBeHidden();
    await expect(page.getByRole('menu')).toBeHidden();
    await avatar.click();
    await expect(page.getByRole('heading', { name: '个人资料', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '返回', exact: true }).click();
    await expect(page.getByRole('heading', { name: '个人资料', exact: true })).toBeHidden();
    const bubble = row.locator('.lounge-bubble');
    await hold(page, bubble);
    const menu = page.getByRole('menu', { name: '消息操作' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText(['复制', '引用回复', '引用到 Agent Hub', '个人资料', '发起私聊', '屏蔽此人']);
    expect(await menu.locator('svg').count()).toBe(6);
    await expect(menu).toHaveCSS('background-color', 'rgb(91, 91, 91)');
    const bounds = (await menu.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    await page.screenshot({ ...screenshot, path: `../../.codex-tmp/lounge-mobile-menu-${width}.png` });
    await menu.getByRole('menuitem', { name: '复制', exact: true }).click();
    await expect(menu).toBeHidden();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied-text'))).toBe('长按消息操作');
    await bubble.click({ button: 'right' });
    await expect(menu.getByRole('menuitem')).toHaveText(['复制', '引用回复', '引用到 Agent Hub', '个人资料', '发起私聊', '屏蔽此人']);
    await menu.getByRole('menuitem', { name: '引用回复' }).click();
    await expect(page.locator('.lounge-reply-draft')).toContainText('长按消息操作');
    await expect(input).toHaveValue('前@bob 后');
    await page.getByRole('button', { name: '取消引用' }).click();
    await page.getByRole('button', { name: '添加内容', exact: true }).click();
    await page.getByRole('button', { name: '历史记录', exact: true }).click();
    await hold(page, page.locator('.lounge-history-message .lounge-avatar'));
    await expect(page.getByRole('textbox', { name: '搜索消息或账户' })).toBeHidden();
    await expect(input).toHaveValue('前@bob @bob 后');
    relay.push('', [pixel]);
    await hold(page, page.locator('.lounge-bubble.image-only').last());
    await expect(page.locator('.lounge-preview')).toBeHidden();
    await menu.getByRole('menuitem', { name: '复制', exact: true }).click();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied-image'))).toMatch(/^image\/png:[1-9]/);
    await page.setViewportSize({ width, height: 450 });
    await hold(page, bubble);
    expect((await menu.boundingBox())!.y + (await menu.boundingBox())!.height).toBeLessThanOrEqual(450);
    await page.screenshot({ ...screenshot, path: `../../.codex-tmp/lounge-mobile-menu-keyboard-${width}.png` });
    await page.keyboard.press('Escape'); await expect(menu).toBeHidden();
    await bubble.dispatchEvent('pointerdown', { pointerId: 4, pointerType: 'touch', isPrimary: true,
      button: 0, clientX: 100, clientY: 200 });
    await bubble.dispatchEvent('pointermove', { pointerId: 4, clientX: 100, clientY: 250 });
    await page.waitForTimeout(650); await expect(menu).toBeHidden();
    await bubble.dispatchEvent('pointercancel', { pointerId: 4 });
    expect(relay.sent).toHaveLength(0);
    await page.setViewportSize({ width, height: 844 });
    await verifyCompactOwnMenu(page, width);
  });
}

async function swipeActions(page: Page, actions: Locator) {
  const box = (await actions.boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  const point = (offset: number) => ({ x: box.x + box.width / 2, y: box.y + offset });
  try {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(box.height - 5)] });
    for (const offset of [75, 48, 25, 5]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(offset)] });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await touch.detach(); }
}

async function checkMenuScrollbar(actions: Locator) {
  expect(await actions.evaluate(node => {
    const style = (part: string) => getComputedStyle(node, '::-webkit-scrollbar' + part);
    return {
      edge: node.getBoundingClientRect().right === node.parentElement!.getBoundingClientRect().right,
      width: style('').width, min: style('-thumb').minHeight, border: style('-thumb').borderRightWidth,
      track: style('-track').backgroundColor, button: style('-button').display,
      overflow: node.scrollHeight > node.clientHeight,
    };
  })).toEqual({ edge: true, width: '8px', min: '36px', border: '2px',
    track: 'rgba(0, 0, 0, 0)', button: 'none', overflow: true });
}

for (const theme of ['light', 'dark']) for (const size of [14, 18]) {
  test(`mobile message menu ${theme} ${size}: limited space keeps the last action reachable`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    const relay = await setupLounge(page, true);
    await page.addInitScript(({ theme, size }) => {
      localStorage.setItem('codex-switch.web.theme.v1', theme);
      localStorage.setItem('codex-switch:global-font-size', String(size));
    }, { theme, size });
    await page.goto(webURL); await relay.ready();
    await page.getByRole('tab', { name: '发现', exact: true }).click();
    await page.locator('.discovery-lounge').click();
    await page.getByRole('button', { name: '群聊', exact: true }).click();
    relay.push('周五下午三点发布，可以吗？');
    const bubble = page.locator('.lounge-bubble').last();
    const menu = page.getByRole('menu', { name: '消息操作' });
    const actions = menu.locator('.lounge-mobile-menu-actions');
    const last = menu.getByRole('menuitem').last();
    await bubble.click({ button: 'right' });
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await actions.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
    await page.keyboard.press('Escape');
    // Keep the layout viewport, as a software keyboard does. Only the visible height shrinks.
    await page.evaluate(() => Object.defineProperties(window.visualViewport!, {
      height: { value: 134 }, offsetTop: { value: innerHeight / 2 - 67 },
    }));
    await hold(page, bubble);
    await expect(page.locator('.adm-toast-mask')).toBeHidden();
    await expect(actions).toHaveCSS('overflow-y', 'auto');
    const box = (await menu.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(110);
    await checkMenuScrollbar(actions);
    const path = `../../.codex-tmp/lounge-menu-compact/phone-${theme}-${size}-scroll`;
    await page.screenshot({ ...screenshot, path: path + '-start.png' });
    await swipeActions(page, actions);
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(last).toHaveText('屏蔽此人');
    await expect.poll(() => actions.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await page.screenshot({ ...screenshot, path: path + '-end.png' });
    await last.click({ trial: true });
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  });
}
