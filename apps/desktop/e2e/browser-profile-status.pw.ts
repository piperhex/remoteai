import { expect, test, type Page } from '@playwright/test';
import type { BrowserRequest } from '../../../shared/browser/automation';

async function openBrowser(page: Page, mode: string, enlarged: boolean) {
  const tab = { id: 'profile-tab', threadId: 'profiles', title: '浏览器', url: '', destination: 'standalone' };
  const query = enlarged ? '&dark=1&font=20' : '';
  await page.setViewportSize({ width: mode === 'phone' ? 393 : enlarged ? 850 : 1280, height: 900 });
  const host = mode === 'phone' ? 'web' : mode;
  await page.goto(`/e2e/browser-extensions-harness.html?bridge&thread=profiles&mode=${host}${query}`);
  if (mode !== 'local') {
    await page.getByRole('button', { name: '浏览器设置', exact: true }).waitFor();
    await page.evaluate(tab => window.dispatchEvent(new CustomEvent('browser-harness-event', {
      detail: { method: 'browser/opened', params: { tab } },
    })), tab);
  }
  await page.getByRole('button', { name: '浏览器设置', exact: true }).click();
}

async function profileService(page: Page, mode: string) {
  const state = { failure: 'offline', selected: 'chrome' };
  const reply = (request?: BrowserRequest) => {
    if (request?.command.action !== 'userAgents') return { tabs: [], entries: [], supported: false };
    if (state.failure === 'load' || (state.failure === 'save' && request.command.selected)) return {};
    state.selected = request.command.selected ?? state.selected;
    return { userAgents: { selected: state.selected, offline: state.failure === 'offline', profiles: [] } };
  };
  await page.route('http://127.0.0.1:1584/request', route =>
    route.fulfill({ json: reply(route.request().postDataJSON()) }));
  if (mode === 'local') {
    await page.exposeFunction('profileFixture', reply);
    await page.addInitScript(() => Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1, unregisterCallback: () => {},
      invoke: async (command: string, args: { request?: BrowserRequest }) => {
        const host = window as unknown as { profileFixture: (request?: BrowserRequest) => unknown };
        if (command === 'browser_inspector') return { open: false, mobile: false };
        return command === 'codex_gui_browser' ? host.profileFixture(args.request) : null;
      },
    }, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} } }));
  }
  return state;
}

for (const mode of ['local', 'remote', 'web', 'phone']) for (const enlarged of [false, true]) {
  test(`${mode} profile status ${enlarged ? 'dark enlarged' : 'light default'}`, async ({ page }, info) => {
    const service = await profileService(page, mode);
    await openBrowser(page, mode, enlarged);
    const settings = page.locator('.browser-bookmark-settings-popup');
    const trigger = settings.getByRole('button', { name: /全局浏览器配置/ });
    const status = settings.locator('.browser-agent-status');
    const webView = settings.getByRole('menuitem', { name: /WebView/ });
    const lastOption = settings.getByRole('menuitem', { name: /Chrome/ });
    const screenshot = async (state: string) => {
      await expect(settings).not.toHaveClass(/-appear|-enter/);
      if (state !== 'collapsed') {
        const popup = settings.locator('.browser-search-dropdown:visible');
        await expect(popup).not.toHaveClass(/-appear|-enter/);
        await expect(popup).toHaveCSS('opacity', '1');
        await expect(status).toBeInViewport();
      }
      const appearance = enlarged ? 'dark-20px' : 'light-14px';
      await settings.screenshot({ path: info.outputPath(`${mode}-${appearance}-${state}.png`) });
    };
    await expect(trigger).toContainText('Chrome（推荐）');
    await expect(settings.getByText(/无法刷新配置/)).toBeHidden();
    await screenshot('collapsed');
    await trigger.click();
    await expect(status).toContainText('无法刷新配置');
    expect((await status.boundingBox())!.y).toBeGreaterThanOrEqual(
      await lastOption.evaluate(element => element.getBoundingClientRect().bottom));
    await screenshot('offline');
    await page.keyboard.press('Escape');
    await expect(status).toBeHidden();
    await trigger.click();
    service.failure = 'save';
    await webView.click();
    await expect(status).toBeVisible();
    await expect(status).not.toContainText('无法刷新配置');
    await expect(trigger).toContainText('Chrome（推荐）');
    await screenshot('save-failure');
    service.failure = '';
    await webView.click();
    await expect(trigger).toContainText('WebView 默认');
    await openBrowser(page, mode, enlarged);
    await expect(trigger).toContainText('WebView 默认');
    await expect(status).toBeHidden();
    await trigger.click();
    await lastOption.click();
    await expect(trigger).toContainText('Chrome');
    await expect(status).toBeHidden();
    await trigger.click();
    await expect(lastOption).toBeVisible();
    await expect(status).toBeHidden();
    service.failure = 'load';
    await openBrowser(page, mode, enlarged);
    await trigger.click();
    await expect(lastOption).toBeDisabled();
    await expect(status).toBeVisible();
    await screenshot('load-failure');
  });
}
