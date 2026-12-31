import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { draftText, localBackend, nativeShell } from './cli-gui-support';

test.use({
  launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }),
  deviceScaleFactor: 1.5,
});

interface ModeTest {
  page: Page;
  editor: Locator;
  local: boolean;
  capture: (name: string) => Promise<Buffer>;
}

async function checkToolbar(page: Page, editor: Locator, title: string) {
  const control = page.locator('[data-composer-mode]');
  await expect(control).toHaveCount(1);
  await expect(control).toHaveText(title);
  await expect(control).toBeVisible();
  await expect(control.getByRole('button')).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(editor).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(control).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const bounds = (await control.boundingBox())!;
  const access = (await page.getByRole('button', { name: /^访问权限：/ }).boundingBox())!;
  const send = (await page.getByRole('button', { name: '发送消息', exact: true }).boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(access.x + access.width - 1);
  expect(bounds.x - access.x - access.width).toBeLessThan(12);
  expect(bounds.x + bounds.width).toBeLessThan(send.x);
  for (const other of [access, send]) {
    expect(Math.abs(bounds.y + bounds.height / 2 - other.y - other.height / 2)).toBeLessThan(3);
  }
  expect(bounds.width).toBeLessThan(100);
  const font = (element: Element) => parseFloat(getComputedStyle(element).fontSize);
  const accessSize = await page.getByRole('button', { name: /^访问权限：/ }).locator('span').evaluate(font);
  expect(await control.locator('span').evaluate(font)).toBeCloseTo(accessSize, 1);
}

async function selectModes({ page, editor, local, capture }: ModeTest, large: boolean) {
  const inputText = () => draftText(editor);
  for (const [command, title] of [['goal', '目标'], ['plan', '计划']]) {
    await editor.fill((large && command === 'plan' ? '／' : '/') + command);
    const entry = local ? page.getByRole('option', { name: new RegExp(title) })
      : page.getByRole('menuitem', { name: title + '模式', exact: true });
    await expect(entry).toBeVisible();
    if (command === 'plan') await capture('menu');
    await editor.press('Enter');
    await expect.poll(inputText).toBe('');
    await expect(editor).toBeFocused();
    await checkToolbar(page, editor, title);
    await capture(command);
  }
  if (large) {
    await page.setViewportSize({ width: 884, height: 820 });
    const access = page.getByRole('button', { name: /^访问权限：/ });
    await expect(access).toBeVisible();
    const control = page.locator('[data-composer-mode]');
    const rect = (await control.boundingBox())!;
    const permission = (await access.boundingBox())!;
    await expect(access.locator('span')).toBeVisible();
    expect(rect.x).toBeGreaterThanOrEqual(permission.x + permission.width - 1);
    expect(Math.abs(rect.y + rect.height / 2 - permission.y - permission.height / 2)).toBeLessThan(3);
    await capture('narrow');
  }
}

async function verifySavedGoal({ page, editor, local, capture }: ModeTest) {
  await editor.fill('/goal 完成界面检查');
  await editor.press('Enter');
  const view = page.getByRole('button', { name: '查看目标', exact: true });
  await expect(view).toBeVisible();
  await expect(page.locator('[data-composer-mode]')).toHaveText('目标');
  await page.mouse.move(0, 0);
  await capture('saved');
  await view.click();
  const details = page.getByRole('dialog');
  await expect(details).toBeVisible();
  if (local) await expect(details.getByRole('textbox')).toHaveValue('完成界面检查');
  else {
    const objective = details.locator('.chat-goal-objective');
    await expect(objective).toHaveText('完成界面检查');
    const textColor = await details.locator('.ant-modal-body').evaluate(el => getComputedStyle(el).color);
    await expect(objective).toHaveCSS('color', textColor);
  }
  await expect(details).toHaveCSS('opacity', '1');
  await expect(details).toBeInViewport({ ratio: 1 });
  await details.hover();
  await capture('details');
  if (local) await details.getByRole('textbox').press('Escape');
  else await details.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(details).not.toBeVisible();
  await page.getByRole('button', { name: '移除目标', exact: true }).click();
  await expect(view).toHaveCount(0);
}

for (const host of ['local', 'remote', 'web']) {
  for (const large of [false, true]) {
    const label = host + (large ? '-dark-large' : '-light');
    test(label + ': slash commands stay beside access and only send the typed task', async ({ page }, info) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setViewportSize({ width: large ? 960 : 1440, height: 900 });
      if (host !== 'web') await nativeShell(page);
      const backend = await localBackend(page);
      await page.goto('/e2e/cli-gui-harness.html?hub&mode=' + host
        + (host === 'local' ? '&native' : '') + (large ? '&large&dark' : ''), { waitUntil: 'domcontentloaded' });
      const editor = page.getByRole('textbox', { name: host === 'local' ? '消息' : '聊天消息', exact: true });
      const requests = async () => host === 'local' ? backend.codexModes :
        page.evaluate(() => Reflect.get(window, 'cliFixture').codexModes as boolean[]);
      const inputText = () => draftText(editor);
      const capture = (name: string) => page.screenshot({ path: info.outputPath(label + '-' + name + '.png'),
        animations: 'disabled', caret: 'initial', style: 'textarea,[contenteditable]{caret-animation:manual}' });
      await expect(editor).toBeEditable({ timeout: 30_000 });
      const controls = { page, editor, local: host === 'local', capture };
      await selectModes(controls, large);
      expect(await requests()).toEqual([]);
      await editor.fill('整理交互流程');
      await editor.press('Enter');
      await expect.poll(requests).toEqual([true]);
      const exit = page.getByRole('button', { name: '退出计划模式', exact: true });
      await expect(exit).toBeEnabled();
      await editor.fill('细化第二步');
      await editor.press('Enter');
      await expect.poll(requests).toEqual([true, true]);
      await expect(exit).toBeEnabled();
      await editor.fill('开始实施');
      await exit.click();
      await expect.poll(inputText).toBe('开始实施');
      await expect(page.locator('[data-composer-mode]')).toHaveCount(0);
      await editor.press('Enter');
      await expect.poll(requests).toEqual([true, true, false]);
      await expect.poll(inputText).toBe('');
      await verifySavedGoal(controls);
      expect(await requests()).toEqual([true, true, false]);
      expect(errors).toEqual([]);
    });
  }
}

test('does not run a plan as a normal prompt on an older remote computer', async ({ page }, info) => {
  await nativeShell(page);
  await localBackend(page);
  await page.goto('/e2e/cli-gui-harness.html?hub&mode=remote&legacyPlan&dark', { waitUntil: 'domcontentloaded' });
  const input = page.getByRole('textbox', { name: '聊天消息', exact: true });
  await expect(input).toBeEditable({ timeout: 30_000 });
  await input.fill('/plan');
  await expect(page.getByRole('menuitem', { name: '计划模式', exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('remote-legacy-menu.png'), caret: 'initial' });
  await input.fill('/plan 检查新功能');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('请先更新所连接电脑上的 Remote AI');
  await expect(input).toHaveValue('/plan 检查新功能');
  expect(await page.evaluate(() => Reflect.get(window, 'cliFixture').codexPrompts)).toEqual([]);
});
