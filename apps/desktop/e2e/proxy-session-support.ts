import type { Page } from '@playwright/test';
import { cloudStorage, enterDiscovery, startDesktop } from './mind-map-support';

export type Host = 'local' | 'remote' | 'hosted-web';

export async function openDiagnostics(page: Page, host: Host, invoke: (command: string, args: unknown) => unknown,
  entry: 'default' | 'sidebar' = 'default') {
  if (host === 'hosted-web') {
    await page.route('**/__codex_switch__/api/invoke', async route => {
      const { command, args } = route.request().postDataJSON();
      try {
        return route.fulfill({ json: { ok: true, result: await invoke(command, args) } });
      } catch (error) {
        return route.fulfill({ json: { ok: false, error: String(error) } });
      }
    });
    if (entry === 'default') {
      await page.goto('/e2e/error-diagnostics-harness.html?logs');
      return;
    }
    await page.route('**/index.html', async route => {
      const response = await route.fetch();
      const marker = '<meta name="codex-switch-runtime" content="hosted">';
      const body = (await response.text()).replace('<head>', '<head>' + marker);
      await route.fulfill({ response, body });
    });
    await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
  } else {
    await startDesktop(page, { ...cloudStorage(), accountHost: invoke }, () => ({}));
    await enterDiscovery(page, host);
  }
  const parent = entry === 'sidebar' ? page.locator('.sidebar-tabs') : page.getByRole('group', { name: '日志诊断' });
  await parent.getByRole('button', { name: '日志诊断', exact: true }).click();
}
