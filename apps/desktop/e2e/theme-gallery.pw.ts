import { test, expect } from '@playwright/test';
import { BUILT_IN_DREAM_SKIN_THEMES } from '../src/dreamSkinBuiltIns';
import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';
import { waitForSkinPreviews } from './agent-hub-skin-checks';

const resources = { installed: true, phase: 'ready', downloadedBytes: 0 };
const readResources = ({ operation }: { operation: string }) =>
  operation === 'dreamSkinResources' ? resources : undefined;

test('a closed ChatGPT window requires confirmation when applying from an open gallery', async ({ page }) => {
  const events = hostedEventsFixture();
  await events.route(page);
  const confirmations: boolean[] = [];
  const status = {
    supported: true, available: true, installed: true, runtimeInstalled: true,
    session: 'active', restartRequired: false, savedThemes: [],
  };
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    let result: unknown = null;
    if (command === 'get_dream_skin_status') result = status;
    if (command === 'set_gui_tool_watch') events.watch(args, readResources);
    if (command === 'get_dream_skin_resources_status') result = resources;
    if (command === 'apply_dream_skin_theme') {
      confirmations.push(args.restartConfirmed);
      if (!args.restartConfirmed) {
        return route.fulfill({ json: { ok: false, error: 'DREAM_SKIN_RESTART_REQUIRED' } });
      }
      result = { ...status, activeThemeId: args.themeId };
    }
    await route.fulfill({ json: { ok: true, result } });
  });
  await page.goto('/e2e/theme-gallery-harness.html');
  const card = page.locator('article').first();
  await card.getByRole('button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('ChatGPT 将退出并重启');
  expect(confirmations).toEqual([false]);
  await dialog.getByRole('button', { name: '退出 ChatGPT 并继续' }).click();
  await expect(card.getByRole('button', { name: '已应用' })).toBeDisabled();
  expect(confirmations).toEqual([false, true]);
});

test('theme cards bound image references while scrolling and release them when closed', async ({ page }, info) => {
  const events = hostedEventsFixture();
  await events.route(page);
  const calls: { themeId: string; thumbnail?: boolean }[] = [];
  let running = 0;
  let peak = 0;
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    let result: unknown = {};
    if (command === 'get_dream_skin_status') result = { supported: true, available: true,
      installed: true, runtimeInstalled: true, session: 'active', savedThemes: [] };
    if (command === 'set_gui_tool_watch') events.watch(args, readResources);
    if (command === 'get_dream_skin_resources_status') result = resources;
    if (command === 'get_dream_skin_theme_preview') {
      calls.push(args); running++; peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 40));
      running--;
      result = `/src-tauri/resources/dream-skin/presets/${args.themeId}/background.jpg`;
    }
    await route.fulfill({ json: { ok: true, result } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/e2e/theme-gallery-harness.html');
  const cards = page.locator('article');
  await expect(cards).toHaveCount(BUILT_IN_DREAM_SKIN_THEMES.length + 1);
  const images = page.locator('article [style*="background-image"]');
  await waitForSkinPreviews(page.getByTestId('gallery-scroll'));
  expect(calls.length).toBeLessThan(30);
  expect(peak).toBeLessThanOrEqual(2);
  expect(calls.every(call => call.thumbnail === true)).toBe(true);
  await expect(page.getByText('80%', { exact: true })).toHaveCSS('white-space', 'nowrap');
  await page.screenshot({ path: info.outputPath('skin-library.png'), animations: 'disabled' });
  const first = cards.first().locator('[style*="background-image"]');
  await expect(first).toHaveCount(1);
  await cards.nth(100).scrollIntoViewIfNeeded();
  await expect(first).toHaveCount(0);
  await expect.poll(() => images.count()).toBeGreaterThan(0);
  expect(await images.count()).toBeLessThan(30);
  await cards.first().scrollIntoViewIfNeeded();
  await expect(first).toHaveCount(1);
  await page.evaluate(() => (window as unknown as { themeGalleryFixture: { show: (value: boolean) => void } })
    .themeGalleryFixture.show(false));
  await expect(images).toHaveCount(0);
  const before = calls.length;
  await page.evaluate(() => (window as unknown as { themeGalleryFixture: { show: (value: boolean) => void } })
    .themeGalleryFixture.show(true));
  await expect.poll(() => calls.length).toBeGreaterThan(before);
});
