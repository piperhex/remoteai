import { expect, test, type Page, type TestInfo } from './official-accounts-test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import type { Request } from '../../../shared/accounts/fingerprint/protocol';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

type Mode = 'local' | 'remote' | 'web';
const modes: Mode[] = ['local', 'remote', 'web'];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const params = new URLSearchParams(location.search);
    const save = (key: string, value: string) => localStorage.setItem('codex-switch:' + key, value);
    save('language', 'zh');
    save('global-font-size', params.get('font') ?? '14');
    save('theme-mode', params.has('dark') ? 'dark' : 'light');
    localStorage.setItem('codex-switch.web.theme.v1', params.has('dark') ? 'dark' : 'light');
    save('account-display-mode', params.has('cards') ? 'cards' : 'table');
    save('providers', JSON.stringify([
      { id: 'relay', name: 'Atlas API', baseUrl: 'https://relay.example.test/v1', model: 'atlas-chat',
        models: ['atlas-chat', 'atlas-pro'], kind: 'custom', apiFormat: 'openaiResponses', active: false,
        hasApiKey: true, supportsFingerprint: true, supportsDirectSwitch: true },
      { id: 'other', name: 'Messages', baseUrl: 'https://messages.example.test/v1', model: 'example',
        models: ['example'], kind: 'custom', apiFormat: 'anthropicMessages', active: false,
        hasApiKey: true, supportsFingerprint: false, supportsDirectSwitch: true },
    ]));
  });
});

const calls = (page: Page) => page.evaluate(() =>
  (window as Window & { fingerprintCalls?: Request[] }).fingerprintCalls ?? []);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const modal = (page: Page) => page.getByRole('dialog').filter({ hasText: '模型指纹检测' });
const accept = (page: Page) => page.locator('.ant-popconfirm .ant-btn-primary');
const entry = (page: Page, mode: Mode) => {
  if (mode === 'remote') return page.getByRole('button', { name: /检测指纹.*Office PC/ });
  const area = mode === 'web' ? '.accounts-grid' : '#account-panel-accounts';
  return page.locator(area).getByRole('button', { name: '检测指纹' }).first();
};

async function open(page: Page, mode: Mode, options = '') {
  const path = mode === 'web' ? '/e2e/official-accounts-web.html' : '/';
  await page.goto(path + '?fingerprint&' + mode + '&' + options, { waitUntil: 'domcontentloaded' });
  if (mode !== 'web') await button(page, '账户管理').click({ timeout: 60_000 });
  await expect(entry(page, mode)).toBeVisible({ timeout: 30_000 });
}

async function capture(page: Page, info: TestInfo, name: string) {
  await expect(page.locator('.ant-modal-zoom-enter-active, .ant-zoom-appear-active')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
}

for (const mode of modes) {
  test(mode + ' compares two models only after confirmation and stops a retry', async ({ page }, info) => {
    await open(page, mode);
    await capture(page, info, mode + '-entry');
    await entry(page, mode).click();
    const dialog = modal(page);
    await expect(dialog.getByText('Atlas API')).toBeVisible();
    await expect(dialog).toContainText({ local: '本机', remote: 'Office PC', web: 'Work PC' }[mode]);
    const html = await dialog.evaluate(element => element.outerHTML);
    expect(html).not.toMatch(/alex.chen@example|studio@northwind|codex@example/);
    if (mode === 'remote') await dialog.getByRole('checkbox').first().check();
    await dialog.getByText('Atlas API').click();
    await expect(dialog).toContainText('已选 2 项');
    await dialog.locator('.ant-select').nth(1).click();
    await page.getByText('atlas-pro', { exact: true }).last().click();
    await capture(page, info, mode + '-selected');
    await button(page, '开始检测').click();
    await expect(page.locator('.ant-popconfirm')).toContainText('6 次请求');
    await accept(page).hover({ trial: true });
    expect((await calls(page)).every(call => call.action === 'list')).toBe(true);
    await capture(page, info, mode + '-confirm');
    await accept(page).click();
    await expect(dialog).toContainText('正在检测');
    await expect(dialog).toContainText('等待检测');
    await capture(page, info, mode + '-running');
    await expect(dialog.getByText('有效样本 3/3')).toHaveCount(2, { timeout: 20_000 });
    const started = (await calls(page)).filter(call => call.action === 'start');
    expect(started.map(call => call.target)).toEqual([
      { kind: 'official', id: mode === 'web' ? 'mock-codex' : 'demo-1', model: 'gpt-5.6-sol' },
      { kind: 'provider', id: 'relay', model: 'atlas-pro' },
    ]);
    expect(new Set(started.map(call => call.runId)).size).toBe(2);
    await capture(page, info, mode + '-comparison');
    await dialog.locator('summary').first().click();
    await expect(dialog.locator('details[open] li')).toHaveCount(5);
    await capture(page, info, mode + '-details');
    await dialog.getByRole('button', { name: '重新检测' }).last().click();
    await expect(page.locator('.ant-popconfirm')).toContainText('3 次请求');
    expect((await calls(page)).filter(call => call.action === 'start')).toHaveLength(2);
    await accept(page).click();
    await expect(page.locator('.ant-popconfirm:visible')).toHaveCount(0);
    await button(page, '停止检测').click();
    await expect(dialog).toContainText('检测已停止');
    await expect(dialog.getByText('有效样本 3/3')).toHaveCount(1);
    expect((await calls(page)).filter(call => call.action === 'cancel')).toHaveLength(1);
    await capture(page, info, mode + '-cancelled');
    await dialog.locator('.ant-modal-close').click();
    await expect(dialog).toBeHidden();
  });
}

for (const mode of modes) {
  test(mode + ' keeps the comparison on language changes at enlarged text size', async ({ page }, info) => {
    await page.setViewportSize({ width: mode === 'web' ? 920 : 795, height: 790 });
    await open(page, mode, 'dark&font=20');
    await entry(page, mode).click();
    const dialog = page.getByRole('dialog').filter({ has: page.locator('.ant-modal-title') });
    if (mode === 'remote') await dialog.getByRole('checkbox').first().check();
    await dialog.getByText('Atlas API').click();
    await button(page, '开始检测').click();
    await accept(page).click();
    await expect(dialog.getByText('有效样本 3/3')).toHaveCount(2, { timeout: 20_000 });
    const titles = { en: 'Model fingerprint check', ja: 'モデルの指紋を調べる',
      ru: 'Проверка отпечатка модели', zh: '模型指纹检测' };
    for (const [language, title] of Object.entries(titles)) {
      await page.evaluate(({ key, language }) => {
        localStorage.setItem(key, language);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: language }));
      }, { key: mode === 'web' ? 'codex-switch.web.language.v1' : 'codex-switch:language', language });
      await expect(dialog.locator('.ant-modal-title')).toContainText(title);
      await expect(dialog.getByRole('article')).toHaveCount(2);
      await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(2);
      expect(await dialog.evaluate(element => [element, ...element.querySelectorAll('article, .ant-modal-footer')]
        .every(item => item.scrollWidth <= item.clientWidth))).toBe(true);
      if (language === 'ru') {
        await dialog.locator('.ant-modal-footer .ant-btn-primary').click();
        const prompt = page.locator('.ant-popconfirm');
        await expect(prompt).toContainText('6 запросов');
        await accept(page).hover({ trial: true });
        await expect(prompt).toBeInViewport();
        await expect(prompt).toHaveCSS('opacity', '1');
        expect(await prompt.evaluate((element: HTMLElement) => element.offsetWidth)).toBeLessThanOrEqual(400);
        await capture(page, info, mode + '-ru-confirm');
        await prompt.locator('.ant-btn-default').click();
        await expect(prompt).not.toBeVisible();
      }
    }
    expect((await calls(page)).filter(call => call.action === 'start')).toHaveLength(2);
    await capture(page, info, mode + '-dark-20-comparison');
  });
}

test('table and card views preselect eligible providers and hide unsupported providers', async ({ page }, info) => {
  for (const view of ['table', 'cards']) {
    await open(page, 'local', view);
    await capture(page, info, view + '-official');
    await page.getByRole('tab', { name: '三方模型及中转' }).click();
    const trigger = page.locator('#account-panel-providers').getByRole('button', { name: '检测指纹' });
    await expect(trigger).toHaveCount(1);
    await trigger.hover();
    await expect(page.getByRole('tooltip', { name: '检测指纹' })).toBeVisible();
    await capture(page, info, view + '-providers');
    await trigger.click();
    await expect(modal(page).getByRole('checkbox', { name: /Atlas API/ })).toBeChecked();
    await expect(modal(page)).toContainText('已选 1 项');
    expect((await calls(page)).every(call => call.action === 'list')).toBe(true);
  }
});

test('very high and low probabilities stay relative to the reference bank', async ({ page }) => {
  await open(page, 'local', 'extreme');
  await entry(page, 'local').click();
  await button(page, '开始检测').click();
  await accept(page).click();
  const dialog = modal(page);
  await expect(dialog).toContainText('置信度 >99.9%', { timeout: 20_000 });
  await dialog.locator('summary').click();
  await expect(dialog.locator('li strong')).toHaveText(['>99.9%', '<0.1%', '<0.1%', '<0.1%', '<0.1%']);
});

test('quota failures stop the round and stay visible without exposing diagnostics', async ({ page }, info) => {
  await open(page, 'local', 'quota');
  await entry(page, 'local').click();
  await button(page, '开始检测').click();
  await accept(page).click();
  await expect(modal(page)).toContainText('可用额度不足');
  await expect(modal(page)).toContainText('有效样本 0/3');
  await capture(page, info, 'quota');
});

test('phone-sized web keeps the native account controls', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/official-accounts-web.html');
  await expect(page.locator('.accounts-grid')).toBeVisible({ timeout: 30_000 });
  await expect(button(page, '检测指纹')).toHaveCount(0);
  await capture(page, info, 'phone-web');
});

for (const mode of modes) {
  for (const font of [14, 20]) {
    for (const dark of [false, true]) {
      const state = [mode, dark ? 'dark' : 'light', font].join('-');
      test(state + ' handles search, carets, overflowing and short lists', async ({ page }, info) => {
        await page.setViewportSize({ width: mode === 'web' ? 920 : 795, height: 790 });
        await open(page, mode, 'many&font=' + font + (dark ? '&dark' : ''));
        await entry(page, mode).click();
        const dialog = modal(page);
        const search = dialog.getByRole('textbox', { name: '搜索账号、渠道或模型' });
        await expect(search).toBeVisible();
        const list = dialog.getByRole('group', { name: '选择检测对象' });
        const layout = () => list.evaluate((element: HTMLElement) => ({
          overflow: element.scrollHeight > element.clientHeight,
          width: element.offsetWidth - element.clientWidth,
          horizontal: element.scrollWidth > element.clientWidth,
          right: element.getBoundingClientRect().right - element.parentElement!.getBoundingClientRect().right,
          track: getComputedStyle(element, '::-webkit-scrollbar').width,
          color: getComputedStyle(element).scrollbarColor,
          arrows: getComputedStyle(element, '::-webkit-scrollbar-button').display,
        }));
        await expect(button(page, '开始检测')).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
        expect(await layout()).toMatchObject({ overflow: true, horizontal: false, right: 0, track: '8px',
          color: 'auto', arrows: 'none' });
        expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        const sizes = await dialog.evaluate(element => [element.querySelector('.ant-modal-title')!,
          element.querySelector('.ant-modal-body')!, element.querySelector('input')!]
          .map(item => parseFloat(getComputedStyle(item).fontSize)));
        if (font === 14) expect(sizes.slice(0, 2)).toEqual(mode === 'web' ? [16, 14] : [14, 12]);
        else expect(sizes[1]).toBeGreaterThan(14);
        const snap = async (suffix: string) => dialog.screenshot({
          path: info.outputPath(state + '-' + suffix + '.png'), animations: 'disabled', caret: 'initial',
          style: 'input { caret-animation: manual; }',
        });
        await list.hover();
        await page.mouse.wheel(0, 5000);
        await expect(dialog.getByText('Cloud API 24')).toBeInViewport();
        const overflowWidth = (await layout()).width;
        await snap('overflow');
        await search.fill('Cloud API 24');
        await search.press('ArrowLeft');
        await expect(search).toBeFocused();
        await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
        expect(await search.evaluate(field => (field as HTMLInputElement).selectionStart)).toBe(11);
        await expect(dialog.getByRole('checkbox')).toHaveCount(1);
        expect((await layout()).overflow).toBe(false);
        expect(overflowWidth - (await layout()).width).toBe(8);
        await snap('search');
        await dialog.getByText('Cloud API 24').click();
        await dialog.locator('.ant-select').click();
        const menu = page.locator('.ant-select-dropdown:visible .rc-virtual-list-holder');
        await menu.hover();
        await expect(menu).toHaveCSS('scrollbar-color', 'auto');
        await page.mouse.wheel(0, 3000);
        await page.getByText('chat-43', { exact: true }).click();
        await expect(dialog.locator('.ant-select-selection-item')).toHaveText('chat-43');
        expect((await calls(page)).every(call => call.action === 'list')).toBe(true);
      });
    }
  }
}
