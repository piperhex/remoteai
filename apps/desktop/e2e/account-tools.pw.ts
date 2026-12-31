import { expect, test, type Page, type TestInfo } from './official-accounts-test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'],
  ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

type Mode = 'local' | 'remote' | 'web';
const label = 'ChatGPT工具';
const trigger = (page: Page) => page.getByRole('button', { name: label, exact: true });
const menu = (page: Page) => page.getByRole('menu', { name: label, exact: true });
const more = (page: Page) => page.locator('.app-menu').getByRole('button', { name: '更多功能', exact: true });
const accountPage = (page: Page) => page.getByRole('button', { name: '账户管理', exact: true });
const capture = (page: Page, info: TestInfo, name: string) =>
  page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });

async function open(page: Page, mode: Mode, dark: boolean, top = false) {
  const font = dark ? 20 : 14;
  await page.setViewportSize(dark ? { width: 920, height: 770 } : { width: 1440, height: 920 });
  await page.addInitScript(({ dark, font, top }) => {
    const save = (key: string, value: string) => localStorage.setItem('codex-switch:' + key, value);
    save('language', 'zh');
    save('theme-mode', dark ? 'dark' : 'light');
    localStorage.setItem('codex-switch.web.theme.v1', dark ? 'dark' : 'light');
    save('global-font-size', String(font));
    save('navigation-style', top ? 'top' : 'sidebar');
    save('local-proxy-port', '8080');
    save('local-proxy-running', 'true');
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Windows',
      getHighEntropyValues: async () => ({ architecture: 'x86', bitness: '64' }) } });
  }, { dark, font, top });
  const path = mode === 'web' ? '/e2e/official-accounts-web.html' : '/';
  await page.goto(path + '?fingerprint&' + mode + '&font=' + font, { waitUntil: 'domcontentloaded' });
  if (mode !== 'web') await accountPage(page).click({ timeout: 90_000 });
  if (mode === 'remote') await expect(page.getByRole('button', { name: /检测指纹.*Office PC/ })).toBeVisible();
  await expect(trigger(page)).toBeInViewport({ ratio: 1, timeout: 30_000 });
  await expect(page.getByRole('button', { name: '工具箱', exact: true })).toHaveCount(0);
  await expect(more(page)).toHaveCount(top ? 1 : 0);
}

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:cloud-user-email', 'sample@example.test');
    localStorage.setItem('codex-switch:cloud-base-url', 'https://fixture.invalid');
  });
}

for (const mode of ['local', 'remote'] as const) {
  for (const dark of [false, true]) {
    const state = mode + (dark ? '-top-dark' : '-top-light');
    test(state + ' keeps More features separate from ChatGPT tools', async ({ page }, info) => {
      await signIn(page);
      await open(page, mode, dark, true);
      if (!dark) await page.setViewportSize({ width: 1440, height: 560 });
      await expect(more(page)).toBeInViewport({ ratio: 1 });
      await expect(page.locator('main').getByRole('button', { name: '更多功能' })).toHaveCount(0);
      await trigger(page).click();
      const tools = menu(page);
      await expect(tools.getByRole('menuitem')).toHaveText([
        '启动 ChatGPT', '重启 ChatGPT', '下载 ChatGPT', '系统提示词', '回收站', 'Codex 配置', 'Codex 配置修复',
      ]);
      await expect(tools).toBeInViewport({ ratio: 1 });
      expect(await tools.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      await capture(page, info, state + '-tools');
      await more(page).click();
      await expect(tools).toBeHidden();
      const navigation = page.getByRole('group', { name: '更多功能', exact: true });
      await expect(navigation.getByRole('button')).toHaveText(['Codex 主题', '插件', '发现', '在线交流', '下载管理']);
      await expect(navigation).toBeInViewport({ ratio: 1 });
      await capture(page, info, state + '-more');
      await navigation.getByRole('button', { name: '发现' }).click();
      await expect(navigation).toBeHidden();
      await expect(more(page)).toBeVisible();
      await expect(trigger(page)).toHaveCount(0);
    });
  }
}

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const dark of [false, true]) {
    const state = mode + (dark ? '-dark-large' : '-light');
    test(state + ' uses one branded menu and keeps display modes out of it', async ({ page }, info) => {
      await open(page, mode, dark);
      const button = trigger(page);
      await expect(button.locator('.lucide-play')).toHaveCount(0);
      const logo = button.locator('.ant-btn-icon > span');
      await expect(logo).not.toHaveCSS('mask-image', 'none');
      await expect(logo).toHaveCSS('background-color', await button.evaluate(el => getComputedStyle(el).color));
      await expect(button).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      await capture(page, info, state + '-closed');
      await button.press('Enter');
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      const list = menu(page);
      await expect(list).toBeInViewport({ ratio: 1 });
      await expect(list.getByRole('menuitem')).toHaveText(mode === 'web' ? ['下载 ChatGPT'] : [
        '启动 ChatGPT', '重启 ChatGPT', '下载 ChatGPT', '系统提示词', 'Codex 主题',
        '插件', '回收站', 'Codex 配置', 'Codex 配置修复',
      ]);
      await expect(list.getByRole('tab')).toHaveCount(0);
      await expect(list).not.toContainText(/表格|卡片/);
      if (mode !== 'web') await expect(list.getByRole('menuitem', { name: '回收站' })).toBeDisabled();
      expect((await list.boundingBox())!.width).toBeLessThanOrEqual(400);
      expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      await capture(page, info, state + '-open');
      await page.keyboard.press('Escape');
      await expect(list).toBeHidden();
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      await expect(button).toBeFocused();
      if (mode === 'web') return;
      await button.click();
      await list.getByRole('menuitem', { name: '系统提示词' }).click();
      await expect(list).toBeHidden();
      await expect(page.getByRole('heading', { name: '系统提示词', exact: true })).toBeVisible();
    });
  }

  test(mode + ' changes the menu labels offline', async ({ page }, info) => {
    await open(page, mode, true, mode !== 'web');
    await page.context().setOffline(true);
    const key = mode === 'web' ? 'codex-switch.web.language.v1' : 'codex-switch:language';
    for (const [language, name, navigation] of [
      ['en', 'ChatGPT Tools', 'More features'], ['ja', 'ChatGPTツール', 'その他の機能'],
      ['ru', 'Инструменты ChatGPT', 'Другие функции'], ['zh', label, '更多功能'], ['unsupported', label, '更多功能'],
    ]) {
      await page.evaluate(({ key, language }) => {
        localStorage.setItem(key, language);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: language }));
      }, { key, language });
      const button = page.getByRole('button', { name, exact: true });
      await expect(button).toBeInViewport({ ratio: 1 });
      if (mode !== 'web') {
        const features = page.locator('.app-menu').getByRole('button', { name: navigation, exact: true });
        await expect(features).toBeInViewport({ ratio: 1 });
      }
      if (language !== 'ru') continue;
      await button.click();
      const translated = page.getByRole('menu', { name, exact: true });
      await expect(translated).toBeInViewport({ ratio: 1 });
      expect(await translated.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await capture(page, info, mode + '-ru');
      await page.keyboard.press('Escape');
      await expect(translated).toBeHidden();
    }
  });
}

test('signed-in tools open the recycle bin and retain restart confirmation', async ({ page }, info) => {
  await signIn(page);
  await open(page, 'local', false);
  await trigger(page).click();
  const recycle = menu(page).getByRole('menuitem', { name: '回收站' });
  await expect(recycle).toBeEnabled();
  await recycle.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('云同步回收站');
  await expect(menu(page)).toBeHidden();
  const search = dialog.getByRole('textbox');
  await search.fill('示例');
  await expect(search).toHaveValue('示例');
  await capture(page, info, 'local-recycle-bin');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await trigger(page).click();
  await menu(page).getByRole('menuitem', { name: '重启 ChatGPT' }).click();
  await expect(dialog).toContainText('确认重启 ChatGPT');
  await expect(menu(page)).toBeHidden();
  await dialog.getByRole('button', { name: /取\s*消/ }).click();
  await expect(dialog).toBeHidden();
});

for (const mode of ['local', 'remote'] as const) {
  for (const dark of [false, true]) {
    const state = mode + (dark ? '-short-dark' : '-short-light');
    test(state + ' scrolls to the last tool', async ({ page }, info) => {
      await open(page, mode, dark);
      await checkScrolling(page, mode === 'remote');
      await capture(page, info, state);
    });
  }
}

async function checkScrolling(page: Page, resizeWhileOpen: boolean) {
  if (resizeWhileOpen) {
    await trigger(page).click();
    await expect(menu(page)).toBeVisible();
  }
  await page.setViewportSize({ width: 1920, height: 520 });
  if (!resizeWhileOpen) await trigger(page).click();
  const list = menu(page);
  await expect(list).toBeInViewport({ ratio: 1 });
  await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect(list).toHaveCSS('scrollbar-color', 'auto');
  await expect(list).toHaveCSS('background-clip', 'border-box');
  expect(await list.evaluate(el => el.offsetWidth - el.clientWidth)).toBe(8);
  const last = list.getByRole('menuitem', { name: 'Codex 配置修复' });
  await list.hover();
  await page.mouse.wheel(0, 900);
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThanOrEqual(1);
}

test('display mode still switches and persists in appearance settings', async ({ page }, info) => {
  await open(page, 'local', false);
  const settings = page.locator('.app-sidebar').getByRole('button', { name: '设置', exact: true });
  for (const [text, mode] of [['卡片', 'cards'], ['表格', 'table']]) {
    await settings.click();
    const search = page.locator('.settings-topbar').getByRole('searchbox');
    await search.fill('账号展示模式');
    await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    const control = page.locator('#account-display-mode');
    await control.getByText(text, { exact: true }).click();
    await expect(control.locator('.ant-segmented-item-selected')).toHaveText(text);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('codex-switch:account-display-mode')))
      .toBe(mode);
    await search.focus();
    await capture(page, info, 'settings-' + mode);
    await accountPage(page).click();
    const account = page.locator('#account-panel-accounts');
    await expect(account.locator(mode === 'cards' ? '.account-card' : 'table').first()).toBeVisible();
  }
});
