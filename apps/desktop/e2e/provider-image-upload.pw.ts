import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { cloudStorage, enterDiscovery, preferences, startDesktop } from './mind-map-support';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

const label = '图片上传与引用';
const toggle = (page: Page) => page.getByRole('switch', { name: label, exact: true });
const modal = (page: Page) => page.locator('.provider-modal:visible');

async function openProviders(page: Page, enlarged: boolean) {
  await page.route(/^https:\/\//, route => route.abort());
  await page.setViewportSize(enlarged ? { width: 900, height: 820 } : { width: 1440, height: 960 });
  await page.addInitScript(big => {
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:navigation-style', 'sidebar');
    localStorage.setItem('codex-switch:theme-mode', big ? 'dark' : 'light');
    localStorage.setItem('codex-switch:global-font-size', big ? '20' : '14');
    if (localStorage.getItem('codex-switch:providers')) return;
    localStorage.setItem('codex-switch:providers', JSON.stringify(['Vision Lab', 'Second'].map((name, index) => ({
      id: 'fixture-' + index, name, kind: 'custom', group: '', hasApiKey: true,
      baseUrl: 'https://vision-' + index + '.example.test/v1', model: 'gpt-5', models: ['gpt-5'],
      apiFormat: 'openaiResponses', modelReasoningEfforts: { 'gpt-5': ['high'] },
      modelContextWindows: { 'gpt-5': 128000 }, imageInputModels: ['gpt-5'], imageInputModelsConfigured: true,
    }))));
  }, enlarged);
  await navigate(page);
}

async function navigate(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const tab = page.locator('.sidebar-tabs').getByRole('button', { name: '账户管理', exact: true });
  await tab.click({ timeout: 40_000 });
  await page.locator('#account-section-providers').click();
  await expect(page.locator('#account-panel-providers')).toBeVisible();
}

async function edit(page: Page, name = 'Vision Lab') {
  const table = page.locator('#account-panel-providers');
  const row = table.locator('tr[data-row-key]').filter({ hasText: name });
  await row.getByRole('button', { name: '编辑 Provider' }).click({ timeout: 8_000 });
  await expect(toggle(page)).toBeVisible();
}

async function capture(page: Page, info: TestInfo, state: string) {
  const control = toggle(page);
  await expect(page.getByText(/TypeError|ReferenceError|Cannot read properties/)).toHaveCount(0);
  await expect(control).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeInViewport();
  await expect(control).toHaveAccessibleDescription(/历史消息和工具结果.*上传到此服务.*文件上传和图片引用.*不会删除/);
  const row = modal(page).locator('.provider-form-switch').filter({ hasText: label });
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport({ ratio: 1 });
  const metrics = await row.evaluate(node => {
    const get = (selector: string) => node.querySelector(selector)!;
    const rect = node.getBoundingClientRect();
    const before = node.previousElementSibling?.getBoundingClientRect();
    const after = node.nextElementSibling?.getBoundingClientRect();
    return { font: getComputedStyle(get('label')).fontSize, hint: getComputedStyle(get('small')).fontSize,
      outsideTop: rect.top - (before?.bottom ?? 0), outsideBottom: (after?.top ?? innerHeight) - rect.bottom,
      insetTop: get('label').getBoundingClientRect().top - rect.top,
      insetBottom: rect.bottom - get('small').getBoundingClientRect().bottom,
      fits: [node, get('label'), get('small')].every(el => el.scrollWidth <= el.clientWidth + 1),
      gap: get('button').getBoundingClientRect().left - get('small').getBoundingClientRect().right };
  });
  expect(metrics.fits).toBe(true);
  expect(metrics.insetTop).toBeGreaterThan(5);
  expect(metrics.insetBottom).toBeGreaterThan(5);
  expect(metrics.gap).toBeGreaterThan(0);
  expect(metrics.outsideTop).toBeGreaterThan(0);
  expect(metrics.outsideBottom).toBeGreaterThan(0);
  await info.attach(state, { body: JSON.stringify(metrics), contentType: 'application/json' });
  await page.screenshot({ path: info.outputPath(state + '.png'), animations: 'disabled', caret: 'initial' });
}

for (const enlarged of [false, true]) {
  const view = enlarged ? 'dark-900-20' : 'light-1440-14';
  test(`manual third-party presets keep their own image preference in ${view}`, async ({ page }, info) => {
    await openProviders(page, enlarged);
    const presets = ['OpenRouter', 'DeepSeek', 'Grok', 'Claude Code', 'Google Antigravity'];
    for (const name of presets) {
      await page.locator('.provider-add-menu-button').click();
      await page.getByRole('menuitem', { name: '添加模型预设' }).click();
      await page.getByText(name, { exact: true }).filter({ visible: true }).click();
      await expect(toggle(page)).not.toBeChecked();
      await toggle(page).click();
      await expect(toggle(page)).toBeChecked();
      await capture(page, info, view + '-' + name.replaceAll(' ', '-'));
      await modal(page).locator('.modal-close').click();
    }
    await page.locator('.provider-add-menu-button').click();
    await page.getByRole('menuitem', { name: '添加上游 Remote AI' }).click();
    await expect(modal(page)).toBeVisible();
    await expect(toggle(page)).toHaveCount(0);
  });

  test(`per-provider image references default off and survive edits and reload in ${view}`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await openProviders(page, enlarged);
    await page.locator('.provider-add-menu-button').click();
    await page.getByRole('menuitem', { name: '添加供应商及中转' }).click();
    await expect(toggle(page)).not.toBeChecked();
    await page.locator('#provider-name').fill('Vision');
    await expect(page.locator('#provider-name')).toHaveValue('Vision');
    await expect(page.locator('#provider-name')).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await capture(page, info, view + '-new');
    await modal(page).locator('.modal-close').click();
    await edit(page);
    await expect(toggle(page)).not.toBeChecked();
    await capture(page, info, view + '-legacy');
    await toggle(page).focus();
    await page.keyboard.press('Space');
    await expect(toggle(page)).toBeChecked();
    await modal(page).getByRole('button', { name: '保存 Provider' }).click();
    await expect(modal(page)).toBeHidden();
    await navigate(page);
    await edit(page, 'Second');
    await expect(toggle(page)).not.toBeChecked();
    await modal(page).locator('.modal-close').click();
    await edit(page);
    await expect(toggle(page)).toBeChecked();
    await capture(page, info, view + '-enabled');
    const address = page.locator('#provider-base-url');
    const old = await address.inputValue();
    await address.fill('https://new.example.test/v1');
    await expect(toggle(page)).not.toBeChecked();
    await address.fill(old);
    await expect(toggle(page)).toBeChecked();
    await modal(page).locator('label').filter({ hasText: label }).click();
    await expect(toggle(page)).not.toBeChecked();
    await modal(page).getByRole('button', { name: '保存 Provider' }).click();
    await expect(modal(page)).toBeHidden();
    await edit(page);
    await expect(toggle(page)).not.toBeChecked();
    expect(errors).toEqual([]);
  });
}

test('the upload notice is available offline in each desktop language', async ({ page }, info) => {
  await openProviders(page, true);
  await edit(page);
  await toggle(page).click();
  const localized = await page.evaluate(async () => {
    const modulePath = '/src/i18n.ts';
    const { translate }: typeof import('../src/i18n') = await import(modulePath);
    return (['ru', 'ja', 'en', 'zh'] as const).map(language => ({
      language, name: translate(language, 'providers.form.imageUpload'),
      hint: translate(language, 'providers.form.imageUploadHint'),
    }));
  });
  expect(new Set(localized.map(copy => copy.name)).size).toBe(4);
  expect(new Set(localized.map(copy => copy.hint)).size).toBe(4);
  await page.context().setOffline(true);
  for (const language of ['ru', 'ja', 'en', 'invalid', 'zh'] as const) {
    await page.evaluate(next => window.dispatchEvent(new StorageEvent('storage', {
      key: 'codex-switch:language', newValue: next,
    })), language);
    const copy = localized.find(item => item.language === (language === 'invalid' ? 'en' : language))!;
    const control = page.getByRole('switch', { name: copy.name, exact: true });
    await expect(control).toBeChecked();
    await expect(control).toHaveAccessibleDescription(copy.hint);
    if (language !== 'invalid') {
      await control.scrollIntoViewIfNeeded();
      const row = modal(page).locator('.provider-form-switch').filter({ hasText: copy.name });
      await row.scrollIntoViewIfNeeded();
      await expect(row).toBeInViewport({ ratio: 1 });
      await expect.poll(() => modal(page).locator(':scope > .provider-form').evaluate(
        form => form.scrollWidth - form.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: info.outputPath('offline-dark-900-20-' + language + '.png'),
        animations: 'disabled', caret: 'initial' });
    }
  }
});

type Host = 'local' | 'remote' | 'hosted-web';

function editingHost() {
  const profile = { id: 'fixture', name: 'Vision Lab', kind: 'custom', group: '', hasApiKey: true, model: 'gpt-5',
    models: ['gpt-5'], modelReasoningEfforts: { 'gpt-5': ['high'] }, modelContextWindows: { 'gpt-5': 128000 },
    apiFormat: 'openaiResponses', baseUrl: 'https://vision.example.test/v1', imageInputModels: ['gpt-5'],
    modelApiFormats: {}, imageInputModelsConfigured: true, modelSelectionControlledByCodex: true,
    balancePlatform: null, fastModeEnabled: true, active: true, autoSwitchEnabled: false };
  const saved: boolean[] = [];
  function invoke(command: string, args: unknown) {
    if (command === 'list_providers') return [profile];
    if (command === 'save_provider') {
      const { provider } = args as { provider: { imageUploadEnabled: boolean } };
      saved.push(provider.imageUploadEnabled);
      Object.assign(profile, provider);
      return profile;
    }
    if (command === 'get_app_settings') return { language: 'zh', privacyMode: false };
    if (command === 'antigravity_account_request' || command === 'claude_account_request') return [];
    if (command === 'get_local_proxy_status') return { running: true, port: 15722 };
    if (command === 'get_recent_proxy_session_latency') return { requestCount: 0, outputRequestCount: 0 };
    if (command === 'codex_gui_account_selection') return { kind: 'provider', id: profile.id };
    if (command === 'get_app_info') return { version: 'test', codexHome: 'C:/fixture' };
    if (command.startsWith('list_') || command.startsWith('fetch_cloud_')) return [];
    return undefined;
  }
  return { invoke, saved };
}

async function openEditorHost(page: Page, host: Host, fixture: ReturnType<typeof editingHost>) {
  await page.route(/^https:\/\//, route => route.abort());
  await page.addInitScript(() => localStorage.setItem('codex-switch:navigation-style', 'sidebar'));
  if (host === 'hosted-web') {
    await hostedEventsFixture().route(page);
    await page.route('**/__codex_switch__/api/invoke', async route => {
      const { command, args } = route.request().postDataJSON();
      const result = command === 'get_cloud_auth_state'
        ? { enabled: true, authenticated: false }
        : fixture.invoke(command, args) ?? null;
      await route.fulfill({ json: { ok: true, result } });
    });
    await page.route('**/index.html', async route => {
      const response = await route.fetch();
      const marker = '<meta name="codex-switch-runtime" content="hosted">';
      await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head>' + marker) });
    });
    await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
  } else {
    await startDesktop(page, { ...cloudStorage(), accountHost: fixture.invoke }, () => ({}));
    await enterDiscovery(page, host);
  }
  await page.locator('.sidebar-tabs').getByRole('button', { name: '账户管理', exact: true }).click();
  await page.locator('#account-section-providers').click({ timeout: 6_000 });
}

for (const host of ['local', 'remote', 'hosted-web'] as const) for (const big of [false, true]) {
  const state = host + (big ? '-dark-900-20' : '-light-1440-14');
  test(`provider settings reach the save command in ${state}`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const fixture = editingHost();
    await preferences(page, big ? 20 : 14, big);
    await page.setViewportSize(big ? { width: 900, height: 820 } : { width: 1440, height: 960 });
    await openEditorHost(page, host, fixture);
    await edit(page);
    await expect(toggle(page)).not.toBeChecked();
    await capture(page, info, state + '-off');
    for (const enabled of [true, false]) {
      await toggle(page).click();
      await modal(page).getByRole('button', { name: '保存 Provider' }).click();
      await expect(modal(page)).toBeHidden();
      await edit(page);
      await expect(toggle(page)).toBeChecked({ checked: enabled });
      if (enabled) await capture(page, info, state + '-on');
    }
    expect(fixture.saved).toEqual([true, false]);
    expect(errors).toEqual([]);
  });
}

async function checkScrolling(page: Page, info: TestInfo, name: string) {
  const form = modal(page).locator(':scope > .provider-form');
  const editor = form.locator('.provider-model-editor');
  const measure = () => form.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const panel = node.closest('.provider-modal')!.getBoundingClientRect();
    const style = getComputedStyle(node, '::-webkit-scrollbar');
    return {
      bottom: node.scrollHeight - node.clientHeight - node.scrollTop,
      horizontal: node.scrollWidth - node.clientWidth,
      right: Math.round(panel.right - bounds.right),
      track: style.width,
    };
  });
  const screenshot = (state: string) => page.screenshot({ path: info.outputPath(name + '-' + state + '.png'),
    animations: 'disabled', caret: 'initial' });
  await expect.poll(measure).toEqual({ bottom: 0, horizontal: 0, right: 0, track: '8px' });
  await expect(toggle(page)).toBeInViewport();
  await screenshot('fits');
  await page.setViewportSize({ width: 900, height: 820 });
  await expect.poll(async () => (await measure()).bottom).toBeGreaterThan(0);
  await expect.poll(measure).toMatchObject({ horizontal: 0, right: 0, track: '8px' });
  await form.hover({ position: { x: 15, y: 30 } });
  await page.mouse.wheel(0, 1500);
  await expect.poll(async () => (await measure()).bottom).toBeLessThanOrEqual(1);
  await editor.locator('.provider-model-add').hover();
  await page.mouse.wheel(1000, 0);
  await expect.poll(() => editor.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  await expect(editor.locator('.provider-model-editor-row .ant-btn').last()).toBeInViewport({ ratio: 1 });
  await expect.poll(() => form.evaluate(node => node.scrollLeft)).toBe(0);
  await screenshot('scrolled');
  await form.hover({ position: { x: 15, y: 30 } });
  await page.mouse.wheel(0, -1500);
  await expect.poll(() => form.evaluate(node => node.scrollTop)).toBe(0);
  const row = form.locator('.provider-form-switch').filter({ hasText: label });
  await expect(row).toBeInViewport({ ratio: 1 });
}

for (const host of ['local', 'remote', 'hosted-web'] as const) {
  for (const size of [14, 20]) for (const dark of [false, true]) {
    const state = host + '-' + (dark ? 'dark' : 'light') + '-' + size;
    test(`image permissions stay readable when the model editor scrolls in ${state}`, async ({ page }, info) => {
      await preferences(page, size, dark);
      await page.setViewportSize({ width: 1540, height: 1280 });
      await openEditorHost(page, host, editingHost());
      await edit(page);
      await checkScrolling(page, info, state);
    });
  }
}
