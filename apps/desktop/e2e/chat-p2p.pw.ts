import { test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { checkP2pRetry, checkP2pSettings, p2pViews, prepareP2pView } from '../../../shared/testing/agentHubP2p.mts';

const require = createRequire(import.meta.url);
const { p2pFixture } = require('../../../shared/remote-chat/testing/p2pFixture') as
  typeof import('../../../shared/remote-chat/testing/p2pFixture');

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

async function mockLocalPc(page: Page, retry = false) {
  const pc = p2pFixture(false, 24, retry);
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    const respond = (result: unknown) => route.fulfill({ json: { ok: true, result } });
    if (command === 'agent_hub_p2p_settings') return respond(pc.read());
    if (command === 'agent_hub_p2p_mappings') return respond(await pc.mappings());
    if (command === 'change_agent_hub_p2p') return respond(pc.edit(args.change));
    if (command === 'list_accounts' || command === 'list_providers') return respond([]);
    if (command === 'codex_gui_auto_switch_settings') return respond({
      enabled: false, switchOnQuotaExhaustion: true, minimumRemainingPercent: 0,
      mode: 'sequential', fallbackProviderId: null, accounts: [],
    });
    return respond({ running: true });
  });
}

for (const host of ['local', 'remote'] as const) {
  test('P2P ' + host + ' recovers when the server lookup fails', async ({ page }) => {
    await prepareP2pView(page, p2pViews[0]);
    await mockLocalPc(page, true);
    await page.goto('/e2e/image-accounts-harness.html?p2p=3&retry&' + host);
    await checkP2pRetry(page, host);
  });
  for (const view of p2pViews) {
    test('P2P ' + host + ' ' + (view.dark ? 'dark' : 'light') + ' ' + view.font, async ({ page }) => {
      await prepareP2pView(page, view);
      await mockLocalPc(page);
      await page.goto('/e2e/image-accounts-harness.html?p2p=24&' + host + (view.dark ? '&dark' : ''));
      await checkP2pSettings(page, host, view);
    });
  }
}
