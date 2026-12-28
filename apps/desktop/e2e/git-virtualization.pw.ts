import { test } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { gitVirtualizationChecks } from './git-virtualization-checks';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

for (const mode of ['local', 'remote', 'web']) {
  gitVirtualizationChecks(mode, '/e2e/workspace-drawer-harness.html');
}
