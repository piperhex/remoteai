import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { testText } from '../../../scripts/i18n-fixture.mjs';
const require = createRequire(import.meta.url);
type ImageFixture = typeof import('../../../shared/remote-chat/testing/imageSettingsFixture');
const { imageSettingsFixture } = require('../../../shared/remote-chat/testing/imageSettingsFixture') as ImageFixture;

async function mockHost(page: Page, count: number, unavailable = false) {
  const images = imageSettingsFixture(count, unavailable);
  const writes: unknown[] = [];
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    const respond = (result: unknown) => route.fulfill({ json: { ok: true, result } });
    if (command === 'codex_gui_image_settings') return respond(await images.read());
    if (command === 'codex_gui_image_input_models') return respond(await images.inputModels(args.id));
    if (command === 'codex_gui_set_image_input_account') {
      writes.push({ input: args.selection });
      return respond(await images.writeInput(args.selection));
    }
    if (command === 'codex_gui_set_image_account') {
      writes.push(args);
      return respond(await images.write(args.selection));
    }
    if (command === 'list_accounts' || command === 'list_providers') return respond([]);
    if (command === 'codex_gui_auto_switch_settings') return respond({
      enabled: false, switchOnQuotaExhaustion: true, minimumRemainingPercent: 0,
      mode: 'sequential', fallbackProviderId: null, accounts: [],
    });
    return respond({ running: true });
  });
  return writes;
}

async function open(page: Page) {
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('.ant-modal .ant-spin-spinning')).toHaveCount(0);
  const tab = page.getByRole('tab', { name: '图像设置' });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}
const option = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });
const capture = (page: Page, name: string) => page.screenshot({
  path: `../../.codex-tmp/image-accounts/desktop-${name}.png`, animations: 'disabled',
});

for (const mode of ['local', 'remote']) {
  for (const dark of [false, true]) {
    for (const font of [14, 20]) {
      const name = `${mode}-${dark ? 'dark' : 'light'}-${font}`;
      test(`image account isolation, overflow and persistence - ${name}`, async ({ page }) => {
        await page.setViewportSize(font === 14 ? { width: 1360, height: 900 } : { width: 738, height: 780 });
        await page.addInitScript(size => localStorage.setItem('codex-switch:global-font-size', String(size)), font);
        const writes = await mockHost(page, 24);
        await page.goto(`/e2e/image-accounts-harness.html?${mode}${dark ? '&dark' : ''}`);
        await open(page);
        const group = page.getByRole('radiogroup', { name: '账户与模型' });
        await expect(option(page, '跟随聊天账户')).toBeChecked();
        await expect(group.getByRole('combobox')).toHaveCount(0);
        await expect(group.getByRole('radio')).toHaveCount(25);
        const list = page.getByRole('region', { name: '账户与模型' });
        const last = option(page, 'team24@example.com');
        expect(await list.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').width)).toBe('8px');
        expect(await list.evaluate(el => getComputedStyle(el).scrollbarColor)).toBe('auto');
        const size = await list.getByRole('searchbox').evaluate(el => getComputedStyle(el).fontSize);
        expect(size).toBe(await list.evaluate(el => getComputedStyle(el).fontSize));
        expect(parseFloat(size)).toBe(font === 14 ? 12 : 16);
        await capture(page, name + '-many');
        await list.scrollIntoViewIfNeeded();
        await list.hover();
        await page.mouse.wheel(0, 5000);
        await expect(last).toBeInViewport();
        await expect(list.getByRole('searchbox')).toBeInViewport();
        await last.click();
        await expect(last).toBeChecked();
        expect(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
        expect(await list.evaluate(el => el.scrollTop > 0 && el.scrollHeight > el.clientHeight)).toBeTruthy();
        expect(writes).toEqual([{ selection: { kind: 'account', id: '000000000000000000000018' } }]);
        await capture(page, name + '-last');
        await page.reload();
        await open(page);
        await expect(last).toBeChecked();
        await expect(last).toBeInViewport();
        const search = page.getByRole('searchbox', { name: '搜索账户或模型' });
        await search.fill('STUDIO');
        await expect(group.getByRole('radio')).toHaveCount(2);
        expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBeTruthy();
        await option(page, 'studio@example.com').click();
        await expect(option(page, 'studio@example.com')).toBeChecked();
        await capture(page, name + '-filtered');
        await option(page, '跟随聊天账户').click();
        await expect(option(page, '跟随聊天账户')).toBeChecked();
        expect(writes.at(-1)).toEqual({ selection: { kind: 'chat' } });
      });
    }
  }
}

test('a text-only chat model explains why the tool can be missing without disabling the account picker',
  async ({ page }) => {
    const writes = await mockHost(page, 3);
    await page.goto('/e2e/image-accounts-harness.html?textOnly');
    await open(page);
    await expect(page.getByText(/聊天模型仅支持文字/)).toBeVisible();
    await option(page, 'design@example.com').click();
    await expect(option(page, 'design@example.com')).toBeChecked();
    expect(writes).toHaveLength(1);
    await capture(page, 'local-text-only');
  });

test('remote read and save failures preserve the last confirmed account and allow retry', async ({ page }) => {
  const writes = await mockHost(page, 3);
  const failOnce = new Set(['codex_gui_image_settings', 'codex_gui_set_image_account']);
  await page.route('**/__codex_switch__/api/invoke', route => {
    const { command } = route.request().postDataJSON();
    if (!failOnce.delete(command)) return route.fallback();
    return route.fulfill({ json: { ok: false, error: 'fixture-private-host-issue' } });
  });
  await page.goto('/e2e/image-accounts-harness.html?remote');
  await open(page);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText(testText('client.imageGeneration.load'));
  await expect(page.getByRole('radio')).toHaveCount(0);
  await capture(page, 'remote-read-error');
  await alert.getByRole('button').click();
  const follow = option(page, '跟随聊天账户');
  await expect(follow).toBeChecked();
  const imageAccount = option(page, 'design@example.com');
  await imageAccount.click();
  await expect(alert).toContainText(testText('client.imageGeneration.save'));
  await expect(follow).toBeChecked();
  await expect(page.getByRole('dialog')).not.toContainText('fixture-private-host-issue');
  await capture(page, 'remote-write-error');
  await imageAccount.click();
  await expect(imageAccount).toBeChecked();
  await expect(alert).toHaveCount(0);
  expect(writes).toHaveLength(1);
});

test('image settings localize the controls while preserving the saved account', async ({ page }) => {
  await mockHost(page, 3);
  await page.setViewportSize({ width: 1260, height: 820 });
  for (const language of ['en', 'ja', 'ru']) {
    const copy = (key: string) => testText('client.imageGeneration.' + key, {}, language);
    await page.goto(`/e2e/image-accounts-harness.html?language=${language}`);
    await page.getByRole('tab', { name: copy('title'), exact: true }).click();
    await expect(option(page, copy('follow'))).toBeVisible();
    if (language === 'en') await option(page, 'design@example.com').click();
    await expect(option(page, 'design@example.com')).toBeChecked();
    await expect(page.getByRole('searchbox', { name: copy('search') })).toBeVisible();
    await capture(page, 'local-' + language);
  }
});

test('unavailable pin stays unselected until the user chooses a replacement', async ({ page }) => {
  const writes = await mockHost(page, 0, true);
  await page.goto('/e2e/image-accounts-harness.html?remote');
  await open(page);
  await expect(page.getByRole('alert')).toContainText('指定的生图账户或模型已不可用');
  await expect(page.getByText(/Codex 已关闭图像生成/)).toBeVisible();
  await expect(page.getByText(/暂无可选账户/)).toBeVisible();
  await expect(option(page, '跟随聊天账户')).not.toBeChecked();
  await capture(page, 'remote-unavailable');
  expect(writes).toHaveLength(0);
  await option(page, '跟随聊天账户').click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: /^完\s*成$/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(/生图请求已达上限/)).toBeVisible();
  await capture(page, 'failure');
});

for (const mode of ['local', 'remote']) {
  for (const dark of [false, true]) {
    test(`route image requests by model - ${mode} ${dark ? 'dark' : 'light'}`, async ({ page }) => {
      const name = mode + (dark ? '-dark-20' : '-light-14');
      await page.setViewportSize(dark ? { width: 738, height: 810 } : { width: 1360, height: 925 });
      await page.addInitScript(size => localStorage.setItem('codex-switch:global-font-size', String(size)),
        dark ? 20 : 14);
      const writes = await mockHost(page, 3);
      await page.goto(`/e2e/image-accounts-harness.html?${mode}&textOnly${dark ? '&dark' : ''}`);
      await open(page);
      const provider = page.getByRole('button', { name: /Creative API/ });
      const draw = page.getByRole('radio', { name: 'image-v3' });
      const input = page.getByRole('button', { name: '图片输入', exact: true });
      const output = page.getByRole('button', { name: '图像生成', exact: true });
      const follow = page.getByRole('radio', { name: '跟随聊天账户' });
      const read = page.getByRole('radio', { name: 'vision-pro' });
      await provider.click();
      await expect(follow).toBeChecked();
      await draw.click();
      await expect(draw).toBeChecked();
      await capture(page, name + '-output');
      await input.click();
      await expect(follow).toBeChecked();
      await provider.click();
      await expect(draw).toHaveCount(0);
      await read.click();
      await expect(read).toBeChecked();
      await expect(page.getByText(/图片输入设置已保存/)).toBeVisible();
      await capture(page, name + '-input');
      await output.click();
      await expect(page.getByText(/聊天模型仅支持文字/)).toHaveCount(0);
      await expect(provider).toContainText('image-v3');
      await provider.click();
      await expect(draw).toBeChecked();
      await input.click();
      await expect(provider).toContainText('vision-pro');
      await page.getByRole('button', { name: /studio@example.com/ }).click();
      const fast = page.getByRole('radio', { name: 'vision-fast' });
      await fast.click();
      await expect(fast).toBeChecked();
      await capture(page, name + '-official-input');
      await page.getByRole('button', { name: '刷新账户列表' }).click();
      await expect(page.getByRole('button', { name: /studio@example.com/ })).toContainText('vision-fast');
      await follow.click();
      await expect(follow).toBeChecked();
      await output.click();
      await expect(provider).toContainText('image-v3');
      await page.getByRole('searchbox', { name: '搜索账户或模型' }).fill('image-v3');
      await provider.click();
      await expect(draw).toBeChecked();
      await expect(page.getByRole('radio', { name: 'image-v2' })).toHaveCount(0);
      await page.getByRole('searchbox', { name: '搜索账户或模型' }).fill('image-v2');
      await expect(provider).toContainText('image-v3');
      await provider.click();
      await expect(draw).toHaveCount(0);
      const alternative = page.getByRole('radio', { name: 'image-v2' });
      await expect(alternative).not.toBeChecked();
      await alternative.click();
      await expect(alternative).toBeChecked();
      await expect(provider).toContainText('image-v2');
      await capture(page, name + '-search-selected');
      expect(writes).toEqual([
        { selection: { kind: 'provider', id: 'creative', model: 'image-v3' } },
        { input: { kind: 'provider', id: 'creative', model: 'vision-pro' } },
        { input: { kind: 'officialModel', id: '000000000000000000000001', model: 'vision-fast' } },
        { input: { kind: 'chat' } },
        { selection: { kind: 'provider', id: 'creative', model: 'image-v2' } },
      ]);
    });
  }
}
