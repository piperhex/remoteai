import { test, expect, type Page } from '@playwright/test';
import { dashboard, deviceBridge, layouts, relay, type Mode } from './android-display-host';
import { first, second, capture, checkDevices, checkInput, checkList, checkReconfigure, checkReturn, checkToolbar,
  frame, openPanel, selectors } from './android-display-checks';

const catalogOnly = process.env.REMOTEAI_ANDROID_CATALOG_ONLY === '1';
test.skip(!process.env.REMOTEAI_ANDROID_SERIAL || !first || !second,
  'Requires explicitly selected Android hardware and two test applications');

async function checkTabs(page: Page, shot: ReturnType<typeof capture>, muted: boolean) {
  const { button, row, search, panel, tabs } = selectors(page);
  await search.fill(second);
  await row(second).getByRole('button').first().click();
  await expect(tabs).toHaveCount(2, { timeout: 18_000 });
  await frame(page);
  await search.clear();
  await button('运行中').click();
  await expect(row(second)).toHaveAttribute('data-active', 'true');
  await page.waitForTimeout(500);
  await shot('two');
  await tabs.first().click();
  await tabs.last().click();
  await tabs.first().click();
  await frame(page);
  await expect(row(first)).toHaveAttribute('data-active', 'true');
  if (muted) {
    await expect(button('取消静音')).toHaveAttribute('aria-disabled', 'false');
    await button('取消静音').click();
    await expect(button('静音')).toBeVisible();
    await button('静音').hover();
    await expect(page.getByRole('slider', { name: '播放音量' })).toHaveAttribute('aria-valuenow', '0.79');
  }
  await button('切换横竖屏').click();
  await page.mouse.move(0, 0);
  await expect.poll(() => panel.locator('canvas').evaluate((node: HTMLCanvasElement) => node.width > node.height),
    { timeout: 12_000 }).toBe(true);
  await frame(page);
  await shot('landscape');
}

for (const mode of ['local', 'remote', 'web'] as Mode[]) for (const layout of layouts) {
  const prefix = (catalogOnly ? 'catalog-' : '') + mode + '-' + layout.suffix;
  test(prefix + ' Android workspace in the dashboard', async ({ page, context }) => {
    const server = await relay(context);
    const bridge = deviceBridge();
    const shot = capture(page, prefix);
    try {
      await dashboard(page, bridge, server.endpoint, { mode, ...layout });
      const { entry, button, row } = selectors(page);
      await expect(entry).toBeVisible();
      if (mode === 'web') await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
      await entry.scrollIntoViewIfNeeded();
      await shot('discover');
      await openPanel(page, mode);
      await checkList(page, shot);
      await checkDevices(page, shot);
      if (catalogOnly) {
        expect(bridge.calls.every(call => call.action === 'state' || call.action === 'apps')).toBe(true);
        return;
      }
      expect(first, 'The mixed input check targets Google Calculator only').toBe('com.google.android.calculator');
      await row(first).getByRole('button').first().click();
      await button('全部').click();
      const muted = await checkInput(page, bridge, shot);
      await checkTabs(page, shot, muted);
      const state = await bridge.state();
      expect(new Set(state.sessions.map(session => session.displayId)).size).toBe(2);
      await checkToolbar(page, mode, shot);
      if (!layout.large) await checkReconfigure(page, bridge, shot);
      await checkReturn(page, bridge, shot);
      if (mode === 'web') {
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(selectors(page).panel).toHaveCount(0);
        await expect(entry).toHaveCount(0);
        await page.setViewportSize({ width: 1280, height: 800 });
        await expect(entry).toBeVisible();
      }
      expect(context.pages()).toHaveLength(mode === 'local' ? 1 : 2);
    } catch (error) {
      bridge.report();
      if (!page.isClosed()) await shot('failure');
      throw error;
    } finally {
      await page.close();
      await server.close();
      await bridge.close();
    }
  });
}
