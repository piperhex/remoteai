import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { draftText } from './cli-gui-support';
import { controls, draft, openThread, type Controls } from './side-chat-support';
import { approvalQuestion } from './workspace-side-chat-fixture';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true', '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

const accessButton = (ui: Controls) => ui.panel.getByRole('button', { name: /^访问权限：/ });

async function verifyLayout(ui: Controls) {
  const buttons = [ui.button('添加图片'), accessButton(ui), ui.model, ui.button('语音输入'), ui.button('发送问题')];
  // Wait for the entire drawer to finish sliding before comparing viewport coordinates.
  await ui.model.click({ trial: true });
  const boxes = [];
  for (const button of buttons) {
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(button).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    boxes.push((await button.boundingBox())!);
  }
  for (let i = 1; i < boxes.length; i++) {
    const left = boxes[i - 1];
    const right = boxes[i];
    const gap = right.x - left.x - left.width;
    expect(gap, JSON.stringify(boxes)).toBeGreaterThanOrEqual(0);
    if (i > 2) expect(gap).toBeLessThanOrEqual(8);
    expect(right.y + right.height / 2).toBeCloseTo(left.y + left.height / 2, 0);
  }
  await expect(ui.input).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
}

async function selectAccess(page: Page, ui: Controls, label: string, phone: boolean) {
  const trigger = accessButton(ui);
  if (phone) await trigger.tap();
  else await trigger.click();
  const menu = page.getByRole(phone ? 'radiogroup' : 'menu', { name: '访问权限' });
  const option = menu.getByRole(phone ? 'radio' : 'menuitemradio', { name: new RegExp('^' + label) });
  await option.click({ trial: true });
  if (label === '请求批准') {
    if (!phone) {
      await option.hover();
      await expect(page.locator('.ant-tooltip:visible').filter({ hasText: '侧栏内容' })).toHaveCount(0);
    }
    await ui.capture('access-menu');
  }
  if (phone) {
    await option.tap();
    await expect(option).toHaveAttribute('aria-checked', 'true');
    await page.touchscreen.tap(24, 60);
  } else await option.click();
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAccessibleName('访问权限：' + label);
}

async function keyboardAccess(page: Page, ui: Controls) {
  const trigger = accessButton(ui);
  const initial = await trigger.getAttribute('aria-label');
  await trigger.press('Enter');
  const menu = page.getByRole('menu', { name: '访问权限' });
  await expect(menu.getByRole('menuitemradio', { checked: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitemradio', { name: /^完全访问/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemradio', { name: /^请求批准/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAccessibleName(initial!);
}

async function dictate(page: Page, ui: Controls, main: Locator) {
  await ui.input.fill('先看布局。');
  await ui.button('语音输入').click();
  const finish = page.getByRole('button', { name: '结束录音并转写' });
  await expect(finish).toBeEnabled();
  await expect(ui.button('发送问题')).toBeDisabled();
  const dialog = page.getByRole('dialog', { name: '语音输入' });
  const phone = !!await ui.panel.getAttribute('data-mobile');
  if (phone) {
    await expect(dialog).toHaveCSS('width', (page.viewportSize()!.width - 48) + 'px');
    await expect(dialog).toContainText(' / 2:00');
  }
  await ui.capture('recording');
  if (!phone) await ui.input.press('Control+Enter');
  await expect(ui.panel.getByRole('article')).toHaveCount(0);
  await finish.click();
  await expect(ui.input).toHaveValue('先看布局。\n帮我看看这个改动。');
  await expect(ui.input).toBeFocused();
  await expect(ui.button('发送问题')).toBeEnabled();
  await ui.capture('transcript');
  await ui.button('语音输入').click();
  await expect(finish).toBeEnabled();
  await page.getByRole('button', { name: '取消语音输入' }).click();
  await expect(ui.input).toHaveValue('先看布局。\n帮我看看这个改动。');
  await expect.poll(() => draftText(main)).toBe(draft);
}

async function dismissWhileRecording(page: Page, ui: Controls, phone: boolean) {
  const text = await ui.input.inputValue();
  await ui.button('语音输入').click();
  const finish = page.getByRole('button', { name: '结束录音并转写' });
  await expect(finish).toBeEnabled();
  if (phone) {
    await page.keyboard.press('Escape');
    await expect(ui.panel).toBeVisible();
  } else {
    await ui.close();
    await ui.open();
  }
  await expect(finish).toBeHidden();
  await expect(ui.button('发送问题')).toBeEnabled();
  await expect(ui.input).toHaveValue(text);
}

async function approval(page: Page, ui: Controls, phone: boolean) {
  await selectAccess(page, ui, '请求批准', phone);
  await ui.input.fill(approvalQuestion);
  await ui.button('发送问题').click();
  await expect(ui.button('拒绝')).toBeVisible();
  await ui.close();
  await ui.open();
  await expect(ui.button('允许这一次')).toBeVisible();
  await ui.capture('approval');
  await ui.button('拒绝').click();
  await expect(ui.panel).toContainText('没有更改文件。');
  await expect(ui.button('允许这一次')).toHaveCount(0);
}

for (const mode of ['local', 'remote', 'web', 'phone']) {
  const phone = mode === 'phone';
  test.describe(mode, () => {
    test.use({ hasTouch: phone, isMobile: phone });
    for (const large of [false, true]) {
      test((large ? 'large' : 'default') + ' side access and voice stay independent', async ({ page }, info) => {
        const main = await openThread(page, { mode, large });
        // Leave enough width for both local composers to expose their permission labels together.
        if (mode === 'local' && !large) await page.setViewportSize({ width: 1720, height: 940 });
        const ui = controls(page, info, { mode, large });
        const parent = page.getByRole('button', { name: /^访问权限：/ });
        const initial = phone ? '访问权限：帮我批准' : await parent.getAttribute('aria-label');
        await ui.open();
        await expect(accessButton(ui)).toHaveAccessibleName(initial!);
        await verifyLayout(ui);
        await ui.capture('inherited');
        if (!phone) await keyboardAccess(page, ui);
        await selectAccess(page, ui, '完全访问', phone);
        await dictate(page, ui, main);
        await dismissWhileRecording(page, ui, phone);
        await approval(page, ui, phone);
        await ui.button('新建侧边聊天').click();
        await expect(accessButton(ui)).toHaveAccessibleName(initial!);
        await ui.button('侧边聊天记录').click();
        await ui.panel.getByRole('button', { name: new RegExp(approvalQuestion) }).click();
        await expect(accessButton(ui)).toHaveAccessibleName('访问权限：请求批准');
        await ui.close();
        if (!phone) await expect(parent).toHaveAccessibleName(initial!);
        await expect.poll(() => draftText(main)).toBe(draft);
      });
    }
    if (phone) test('narrow phone keeps the native recording inset at maximum font size', async ({ page }, info) => {
      const options = { mode, maximum: true, dark: true };
      const main = await openThread(page, options);
      const ui = controls(page, info, options);
      await ui.open();
      await verifyLayout(ui);
      await ui.capture('inherited');
      await selectAccess(page, ui, '请求批准', true);
      await dictate(page, ui, main);
      await dismissWhileRecording(page, ui, true);
    });
    if (mode !== 'local') test('previous image-capable host keeps read-only tools', async ({ page }, info) => {
      await openThread(page, { mode, legacyAccess: true });
      const ui = controls(page, info, { mode });
      await ui.open();
      await expect(ui.model).toBeVisible();
      await expect(accessButton(ui)).toHaveCount(0);
      await expect(ui.button('语音输入')).toBeEnabled();
    });
  });
}
