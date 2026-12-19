import type { Page } from '@playwright/test';
import { cloudStorage, enterDiscovery, startDesktop } from './mind-map-support';

export type Host = 'local' | 'remote' | 'hosted-web';

export async function openDiagnostics(page: Page, host: Host, invoke: (command: string, args: unknown) => unknown) {
  if (host === 'hosted-web') {
    await page.route('**/__codex_switch__/api/invoke', async route => {
      const { command, args } = route.request().postDataJSON();
      try {
        return route.fulfill({ json: { ok: true, result: await invoke(command, args) } });
      } catch (error) {
        return route.fulfill({ json: { ok: false, error: String(error) } });
      }
    });
    await page.goto('/e2e/error-diagnostics-harness.html?logs');
  } else {
    await startDesktop(page, { ...cloudStorage(), accountHost: invoke }, () => ({}));
    await enterDiscovery(page, host);
    await page.getByRole('group', { name: '日志诊断' }).getByRole('button', { name: '日志诊断', exact: true }).click();
  }
}
