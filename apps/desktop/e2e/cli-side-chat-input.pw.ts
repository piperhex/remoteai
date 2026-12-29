import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { draftText, localBackend, nativeShell } from './cli-gui-support';
import { mainSideChatThread, resetSideChatFixture, sideChatFixture } from './workspace-side-chat-fixture';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

const icon = 'src-tauri/icons/128x128.png';
const draft = '评审结束后再整理建议。';
const question = '对照这张图，看看当前项目里有哪些文件。';
const answer = '已收到图片，并查看了当前项目的文件列表。';
type Scenario = { mode: string; large?: boolean; legacy?: boolean; extended?: boolean; native?: boolean };

async function windowsImages(page: Page) {
  await nativeShell(page);
  const file = { name: 'side.png', mimeType: 'image/png', data: readFileSync(icon, 'base64') };
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'codex_gui_remote_clipboard_images') {
      return route.fulfill({ json: { ok: true, result: [file] } });
    }
    if (command === 'codex_gui_dropped_files') {
      expect(args.request).toMatchObject({ mode: 'remote', paths: ['C:/fixture/side.png'] });
      return route.fulfill({ json: { ok: true, result: { files: [file], references: [] } } });
    }
    await route.fallback();
  });
}

async function openThread(page: Page, { mode, large, legacy, extended, native }: Scenario) {
  resetSideChatFixture();
  const phone = mode === 'phone';
  page.setDefaultTimeout(15_000);
  test.setTimeout(210_000);
  page.setDefaultNavigationTimeout(150_000);
  await page.setViewportSize(phone ? { width: large ? 360 : 390, height: large ? 800 : 844 }
    : { width: large ? 1080 : 1520, height: 940 });
  await localBackend(page, true, { threads: [mainSideChatThread], sideChat: sideChatFixture });
  if (native) await windowsImages(page);
  await page.goto('/e2e/cli-gui-harness.html?sideChat&mode=' + (phone ? 'web' : mode)
    + (native ? '&native' : '')
    + (large ? '&large&dark' : '') + (legacy ? '&legacySide' : '') + (extended ? '&sideCatalog' : ''));
  const open = page.getByRole('button', { name: /^(展开对话列表|打开聊天列表)$/ });
  if (phone || await open.isVisible()) await open.click();
  const running = page.locator('[data-running-conversations] button[aria-expanded="true"]');
  if (await running.isVisible()) await running.click();
  await page.getByRole('button', { name: mainSideChatThread.name!, exact: true }).last().click();
  await expect(page.getByText('我会先在独立的工作树里查看改动', { exact: false })).toBeVisible();
  if (await running.isVisible()) await running.click();
  const main = page.getByRole('textbox', { name: /^(聊天)?消息$/ });
  await main.fill(draft);
  return main;
}

function controls(page: Page, info: TestInfo, { mode, large, extended }: Scenario) {
  const name = mode + (large ? '-dark-font20' : '-light-font14') + (extended && !large ? '-many' : '');
  const phone = mode === 'phone';
  const capture = (state: string) => page.screenshot({ path: info.outputPath(name + '-' + state + '.png'),
    caret: 'initial', animations: 'disabled' });
  const panel = page.getByRole('region', { name: '侧边聊天', exact: true });
  const button = (label: string) => panel.getByRole('button', { name: label, exact: true });
  const open = async (first = false) => {
    if (phone) {
      await page.getByRole('button', { name: testText('client.git.openTools'), exact: true }).tap();
      const firstTool = page.locator('.chat-tools-menu button:visible').first();
      await expect(firstTool).toHaveText('侧边聊天');
      if (first) {
        await firstTool.tap({ trial: true });
        await expect(page.locator('.ant-popover:visible').filter({ has: firstTool })).toHaveCSS('opacity', '1');
        await capture('tools');
      }
      await firstTool.tap();
    } else await page.keyboard.press('Control+Alt+s');
    await expect(panel).toBeVisible();
    if (phone) {
      await expect.poll(() => panel.evaluate(node => Math.round(node.getBoundingClientRect().bottom - innerHeight)))
        .toBe(0);
    }
  };
  const close = async () => {
    if (phone) await panel.getByRole('button', { name: /^关闭/ }).tap();
    else await page.getByRole('button', { name: '关闭详情抽屉' }).click();
    await expect(panel).toBeHidden();
  };
  return { open, close, panel, button, capture, model: button('选择模型'), input: panel.getByRole('textbox'),
    photo: panel.getByRole('img', { name: '待发送图片 1' }) };
}
type Controls = ReturnType<typeof controls>;

async function expectChatScrollbar(list: Locator) {
  const style = await list.evaluate(element => {
    const track = getComputedStyle(element, '::-webkit-scrollbar');
    const thumb = getComputedStyle(element, '::-webkit-scrollbar-thumb');
    return { track: track.width, thumb: thumb.minHeight, inset: thumb.borderRightWidth };
  });
  expect(style).toEqual({ track: '8px', thumb: '36px', inset: '2px' });
}

async function swipeList(page: Page, list: Locator, direction: 'start' | 'end' = 'end') {
  // Let the popup finish positioning before deriving touch coordinates from its bounding box.
  await list.tap({ trial: true });
  const rect = await list.boundingBox();
  if (!rect) throw new Error('Missing scroll viewport');
  const session = await page.context().newCDPSession(page);
  const x = rect.x + rect.width / 2;
  const touch = (ratio: number) => [{ x, y: rect.y + rect.height * (direction === 'end' ? ratio : 1 - ratio) }];
  try {
    for (let swipe = 0; swipe < 5; swipe++) {
      const distance = await list.evaluate((node, target) => target === 'start' ? node.scrollTop
        : node.scrollHeight - node.clientHeight - node.scrollTop, direction);
      if (distance < 1) break;
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(.9) });
      for (const ratio of [.8, .6, .4, .2, .1]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(ratio) });
      }
      // Lift the finger at rest so momentum scrolling will not swallow the next tap.
      await page.waitForTimeout(150);
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(.099) });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
  } finally { await session.detach(); }
}

async function chooseModel(page: Page, ui: Controls, { mode, extended }: Scenario) {
  const { panel, button, model, input, capture } = ui;
  await expect(model).toHaveText('GPT-6');
  await expect(model).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(input).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  if (mode === 'phone') await model.tap();
  else await model.click();
  await expect(button('GPT-6')).toHaveAttribute('aria-pressed', 'true');
  await capture('models');
  const list = panel.getByRole('navigation', { name: '选择模型' });
  await expectChatScrollbar(list);
  const overflows = () => list.evaluate(node => node.scrollHeight > node.clientHeight);
  expect(await overflows()).toBe(!!extended);
  if (extended) {
    if (mode === 'phone') {
      await swipeList(page, list);
    } else {
      await list.hover();
      await page.mouse.wheel(0, 2200);
    }
    await expect(button('Test model 30')).toBeInViewport();
    await capture('last-model');
    await panel.getByRole('searchbox').fill('mini');
    await expect(list.getByRole('button')).toHaveCount(1);
    expect(await overflows()).toBe(false);
    await capture('search');
  }
  if (mode === 'phone') await button('GPT-6 Mini').tap();
  else await button('GPT-6 Mini').click();
  await expect(model).toHaveText('GPT-6 Mini');
}

async function composeQuestion(page: Page, ui: Controls) {
  const { button, photo, input, capture, panel } = ui;
  // Text-only pastes, even long ones, should remain editable in the side question.
  const acceptsText = await input.evaluate(field => {
    const data = new DataTransfer();
    data.setData('text/plain', '一行内容\n'.repeat(201));
    return field.dispatchEvent(new ClipboardEvent('paste', {
      clipboardData: data, bubbles: true, cancelable: true,
    }));
  });
  expect(acceptsText).toBe(true);
  const picker = page.waitForEvent('filechooser');
  await button('添加图片').click();
  await (await picker).setFiles([icon, 'src-tauri/icons/32x32.png']);
  await button('移除图片 2').click();
  await expect(photo).toBeVisible();
  await expect(button('发送问题')).toBeEnabled();
  await input.fill(question);
  await capture('draft');
  if (await panel.getAttribute('data-mobile')) {
    await page.evaluate(() => document.documentElement.style.setProperty('--chat-height', '386px'));
    await expect(button('发送问题')).toBeVisible();
    const rect = await button('发送问题').boundingBox();
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(386);
    await capture('keyboard');
    await page.evaluate(() => document.documentElement.style.removeProperty('--chat-height'));
    await expect.poll(async () => (await button('发送问题').boundingBox())?.y).toBeGreaterThan(600);
  }
}

async function pullDownDrawer(page: Page, panel: Locator) {
  const handle = page.getByRole('button', { name: testText('client.sheet.dragToClose') }).last();
  await handle.tap({ trial: true });
  const area = await handle.boundingBox();
  if (!area) throw new Error('The drawer handle is missing');
  const finger = (dy: number) => [{ x: area.x + area.width / 2, y: area.y + area.height / 2 + dy }];
  const touch = await page.context().newCDPSession(page);
  try {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: finger(0) });
    for (const offset of [20, 45, 85, 120]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: finger(offset) });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await touch.detach(); }
  await expect(panel).toBeHidden();
}

async function sendPhoto(page: Page, main: Locator, ui: Controls) {
  const { open, close, button, photo, model, input, capture, panel } = ui;
  await composeQuestion(page, ui);
  if (await panel.getAttribute('data-mobile')) await pullDownDrawer(page, panel);
  else await close();
  await expect.poll(() => draftText(main)).toBe(draft);
  await open();
  await expect(input).toHaveValue(question);
  await expect(model).toHaveText('GPT-6 Mini');
  await expect(photo).toBeVisible();
  await button('发送问题').click();
  await expect(panel).toContainText(answer);
  const exchange = panel.getByRole('article').first();
  await expect(exchange).toContainText(question);
  await expect(exchange).toContainText(/命令/);
  await expect(exchange.locator('img').first()).toBeVisible();
  await expect(photo).toBeHidden();
  await expect(input).toHaveValue('');
  await capture('tool-answer');
  await exchange.locator('img').first().click();
  const preview = page.locator('dialog.cs-image-viewer[open]');
  await expect(preview).toBeVisible();
  await preview.locator('.cs-image-stage img').evaluate(image => (image as HTMLImageElement).decode());
  await capture('preview');
  if (await panel.getAttribute('data-mobile')) {
    await expect(preview.locator('.cs-image-toolbar, .cs-image-close')).toHaveCount(0);
    await preview.locator('.cs-image-stage').tap();
  } else {
    await expect(preview.locator('.cs-image-close')).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await expect(preview).toBeHidden();
  await expect(panel).toBeVisible();
}

async function imageOnlyAndHistory(ui: Controls, mode: string) {
  const { input, button, photo, model, panel } = ui;
  await input.evaluate((field, { base64, paste }) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    data.items.add(new File([bytes], 'side.png', { type: 'image/png' }));
    field.dispatchEvent(paste
      ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
      : new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, { base64: readFileSync('src-tauri/icons/32x32.png', 'base64'), paste: mode !== 'web' });
  await expect(photo).toBeVisible();
  await ui.capture('image-only');
  await button('发送问题').click();
  await expect(panel.getByText(answer, { exact: true })).toHaveCount(2);
  await panel.getByRole('article').last().locator('img').first().click();
  const viewer = panel.locator('dialog.cs-image-viewer[open]');
  await expect(viewer.locator('.cs-image-previous')).toBeEnabled();
  await viewer.locator('.cs-image-previous').click();
  await expect(viewer.locator('.cs-image-next')).toBeEnabled();
  await viewer.press('Escape');
  await expect(viewer).toBeHidden();
  await button('新建侧边聊天').click();
  await expect(model).toHaveText('GPT-6');
  await expect(panel.getByRole('article')).toHaveCount(0);
  await button('侧边聊天记录').click();
  await expect(panel.getByRole('button', { name: question })).toBeVisible();
  await ui.capture('side-history');
  await panel.getByRole('button', { name: question }).click();
  await expect(model).toHaveText('GPT-6 Mini');
  await expect(panel.getByRole('article')).toHaveCount(2);
  await input.fill('先停一下');
  await button('发送问题').click();
  await button('停止回答').click();
  await expect(panel).toContainText(testText('client.chat.stopped'));
  await ui.capture('stopped');
}

for (const mode of ['local', 'remote', 'web', 'phone']) {
  test.describe(mode, () => {
    test.use({ hasTouch: mode === 'phone', isMobile: mode === 'phone' });
    test(mode + ' scrolls and filters a long model catalog at default size', async ({ page }, info) => {
      const scenario = { mode, extended: true };
      await openThread(page, scenario);
      const ui = controls(page, info, scenario);
      await ui.open();
      await chooseModel(page, ui, scenario);
      await ui.close();
    });
    for (const large of [false, true]) {
      const name = mode + (large ? '-dark-font20' : '-light-font14');
      test(name + ' chooses a side model and sends images independently', async ({ page }, info) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const scenario = { mode, large, extended: large };
        const main = await openThread(page, scenario);
        const ui = controls(page, info, scenario);
        await ui.open(true);
        await expect(ui.model).toBeEnabled();
        await ui.capture('side-empty');
        await chooseModel(page, ui, scenario);
        await sendPhoto(page, main, ui);
        await imageOnlyAndHistory(ui, mode);
        await ui.close();
        await expect.poll(() => draftText(main)).toBe(draft);
        expect(errors).toEqual([]);
      });
    }
  });
}

for (const mode of ['local', 'remote']) {
  test(mode + ' Windows image paste and drop stay in the side composer', async ({ page }, info) => {
    const scenario = { mode, native: true };
    const main = await openThread(page, scenario);
    const ui = controls(page, info, scenario);
    await ui.open();
    await expect(ui.input).toBeFocused();
    await ui.input.dispatchEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true });
    await expect(ui.photo).toBeVisible();
    await ui.input.evaluate(element => {
      const { left, top } = element.getBoundingClientRect();
      const host = window as unknown as { emitNativeTestEvent: (name: string, value: unknown) => void };
      host.emitNativeTestEvent('tauri://drag-drop', { paths: ['C:/fixture/side.png'],
        position: { x: (left + 8) * devicePixelRatio, y: (top + 8) * devicePixelRatio } });
    });
    await expect(ui.button('移除图片 2')).toBeVisible();
    await expect(ui.button('发送问题')).toBeEnabled();
    await ui.capture('native-images');
    await ui.close();
    await expect.poll(() => draftText(main)).toBe(draft);
    await expect(page.getByRole('button', { name: '移除图片 1' })).toBeHidden();
  });
}

test.describe('small phone tools popover', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const large of [false, true]) {
    test('scrolls to the last item ' + (large ? 'with enlarged text' : 'at default size'), async ({ page }, info) => {
      const scenario = { mode: 'phone', large };
      await openThread(page, scenario);
      const menu = page.locator('.chat-tools-menu:visible');
      const tools = page.getByRole('button', { name: testText('client.git.openTools'), exact: true });
      await tools.tap();
      await expect(menu).toBeVisible();
      await expectChatScrollbar(menu);
      expect(await menu.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
      await tools.tap();
      await expect(menu).toBeHidden();
      await page.setViewportSize({ width: 560, height: 284 });
      await tools.tap();
      await expect(menu).toBeVisible();
      expect(await menu.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
      await swipeList(page, menu);
      await expect(menu.getByRole('button').last()).toBeInViewport();
      const ui = controls(page, info, scenario);
      await ui.capture('tools-landscape');
      await swipeList(page, menu, 'start');
      await menu.getByRole('button', { name: '侧边聊天' }).tap();
      await expect(ui.model).toBeEnabled();
      await ui.model.tap({ trial: true });
      await expect(ui.input).toBeInViewport({ ratio: 1 });
      await expect(ui.panel.getByText(testText('client.sideChat.hint'))).toBeInViewport({ ratio: 1 });
      await ui.capture('empty-landscape');
      const picker = page.waitForEvent('filechooser');
      await ui.button('添加图片').tap();
      await (await picker).setFiles(icon);
      await expect(ui.photo).toBeVisible();
      await ui.input.fill(question.repeat(4));
      await expect(ui.photo).toBeInViewport({ ratio: 1 });
      await expect(ui.input).toBeInViewport({ ratio: 1 });
      const visibleLines = await ui.input.evaluate(field => {
        const style = getComputedStyle(field);
        return (field.clientHeight - parseFloat(style.paddingBlockStart) - parseFloat(style.paddingBlockEnd))
          / parseFloat(style.lineHeight);
      });
      expect(visibleLines).toBeCloseTo(2, 1);
      await expect(ui.button('发送问题')).toBeInViewport({ ratio: 1 });
      await ui.capture('draft-landscape');
      await expect(ui.button('移除图片 1')).toBeInViewport({ ratio: 1 });
      await ui.input.fill(question.repeat(2));
      await page.setViewportSize({ width: 360, height: 800 });
      await expect.poll(() => ui.input.evaluate(field => field.scrollHeight - field.clientHeight))
        .toBeLessThanOrEqual(1);
      await expect(ui.photo).toBeInViewport({ ratio: 1 });
      await expect(ui.input).toHaveValue(question.repeat(2));
      await expect(ui.button('发送问题')).toBeInViewport({ ratio: 1 });
      await ui.close();
    });
  }
});

for (const mode of ['remote', 'web', 'phone']) {
  test.describe(mode + ' with a text-only host', () => {
    const phone = mode === 'phone';
    test.use({ hasTouch: phone, isMobile: phone });
    test('older hosts keep side chat text-only', async ({ page }, info) => {
      const options = { mode, legacy: true };
      const main = await openThread(page, options);
      const { panel, open, input, button, capture, close } = controls(page, info, options);
      await open();
      if (!phone) await expect(input).toBeFocused();
      await expect(panel.getByRole('button', { name: /选择模型|添加图片/ })).toHaveCount(0);
      await input.fill('你刚说的工作树是什么？');
      await expect(button('发送问题')).toBeEnabled();
      await input.press('Enter');
      if (phone) {
        await expect(input).toHaveValue('你刚说的工作树是什么？\n');
        await button('发送问题').tap();
      }
      await expect(panel).toContainText('另一份工作目录');
      await expect(panel.getByRole('article')).toHaveCount(1);
      await capture('legacy');
      await close();
      await expect.poll(() => draftText(main)).toBe(draft);
    });
  });
}
