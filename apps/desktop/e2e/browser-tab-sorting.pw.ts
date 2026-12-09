import { chromium, expect, test, type Page } from '@playwright/test';
import {
  dockTabAtEnd, expectBrowserToolbarAligned, verifyBrowserTabSorting,
  verifyBrowserTabSortOverflow, verifyBrowserTabMotion,
} from '../../../shared/testing/browserTabSorting.mts';

test.use({ video: { mode: 'on', size: { width: 1440, height: 800 } } });

for (const mode of ['local', 'remote']) {
  for (const enlarged of [false, true]) {
    test(`${mode} tab sorting ${enlarged ? 'dark narrow enlarged' : 'light wide'}`, async ({ page }, info) => {
      await page.setViewportSize({ width: enlarged ? 1000 : 1440, height: 800 });
      await verifyBrowserTabSorting(page, info,
        `/e2e/browser-bookmarks-harness.html?mode=${mode}${enlarged ? '&dark=1&font=20' : ''}`);
    });
  }
  test(`${mode} overflowing tab sorting`, async ({ page }, info) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await verifyBrowserTabSortOverflow(page, info, `/e2e/browser-bookmarks-harness.html?mode=${mode}`);
  });
}

test('local tab follows pointer, slides neighbors and supports touch', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await verifyBrowserTabMotion(page, info, '/e2e/browser-bookmarks-harness.html?mode=local');
});

test('application titlebar sorts portalled browser tabs and keeps page contents', async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'en');
    localStorage.setItem('codex-switch:navigation-style', 'sidebar');
  });
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.context().route('**/titlebar-sort/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: `<title>${decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)!)}</title>
      <input aria-label="draft">` }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('.sidebar-tabs').getByRole('button', { name: 'Browser', exact: true }).click();
  const titlebar = page.locator('.browser-tabstrip-host');
  const browser = page.locator('.browser-main-page');
  const tabs = titlebar.getByRole('tab');
  for (const name of ['WMS', 'Remote AI', 'Help']) {
    if (name !== 'WMS') await titlebar.getByRole('button', { name: 'New tab', exact: true }).click();
    const address = browser.getByRole('combobox');
    await address.fill(new URL(`/titlebar-sort/${encodeURIComponent(name)}`, page.url()).href);
    await address.press('Enter');
    await browser.locator('.pm-browser-page:visible iframe').contentFrame().getByRole('textbox').fill(name);
  }
  const source = await tabs.last().boundingBox(), target = await tabs.first().boundingBox();
  if (!source || !target) throw new Error('Missing titlebar tabs');
  await page.mouse.move(source.x + 40, source.y + source.height / 2); await page.mouse.down();
  await page.mouse.move(target.x + 20, target.y + target.height / 2, { steps: 12 });
  await page.screenshot({ path: info.outputPath('desktop-titlebar-dragging.png') });
  await page.mouse.up();
  await expect(tabs).toHaveText(['Help', 'WMS', 'Remote AI']);
  await expect(browser.locator('.pm-browser-page:visible iframe').contentFrame().getByRole('textbox'))
    .toHaveValue('Help');
  await page.screenshot({ path: info.outputPath('desktop-titlebar-sorted.png'), animations: 'disabled' });
  await tabs.first().hover();
  const opened = page.waitForEvent('popup');
  await page.mouse.down();
  await page.mouse.move(430, 215, { steps: 12 });
  const popup = await opened;
  await expect(popup.getByRole('tab')).toHaveText('Help');
  await page.mouse.up();
  await expect(popup.frameLocator('iframe[data-browser-frame]').getByRole('textbox')).toHaveValue('Help');
  await dockTabAtEnd(page, popup, titlebar.locator('.pm-browser-titlebar'), info);
  await expect(tabs).toHaveText(['WMS', 'Remote AI', 'Help']);
  await expect.poll(() => popup.isClosed()).toBe(true);
});

// Set BROWSER_TEST_CDP_URL to the isolated opens_conversation_browser WebView2 fixture.
type NativeHost = Window & { __TAURI_INTERNALS__: Pick<typeof import('@tauri-apps/api/core'), 'invoke'> };
type Point = { x: number; y: number };
type NativeMonitor = { position: Point; workArea: { position: Point; size: { width: number; height: number } } };

async function detachAtScreenEdge(page: Page, nearStart: boolean) {
  await page.evaluate(() => (window as NativeHost).__TAURI_INTERNALS__.invoke('fixture_size',
    { width: 760, height: 520 }));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(760);
  const { origin, area, scale } = await page.evaluate(async nearStart => {
    const { invoke } = (window as NativeHost).__TAURI_INTERNALS__;
    const origin = await invoke<Point>('plugin:window|inner_position', { label: 'main' });
    const current = await invoke<NativeMonitor>('plugin:window|current_monitor', { label: 'main' });
    const monitors = await invoke<NativeMonitor[]>('plugin:window|available_monitors');
    const other = monitors.find(m => m.position.x !== current.position.x || m.position.y !== current.position.y);
    const target = nearStart ? current : other ?? current;
    return { origin, area: target.workArea, scale: devicePixelRatio };
  }, nearStart);
  const release = {
    x: area.position.x + (nearStart ? 12 : area.size.width - 12),
    y: area.position.y + (nearStart ? 5 : area.size.height - 5),
  };
  const x = (release.x - origin.x) / scale, y = (release.y - origin.y) / scale;
  expect(x < 0 || x >= 760 || y < 0 || y >= 520).toBe(true);
  await page.getByRole('tab').hover({ position: { x: 25, y: 12 } });
  await page.mouse.down();
  await page.mouse.move(300, 180, { steps: 8 });
  return { release, client: { x, y } };
}

async function dockFromScreenEdge(main: Page, popup: Page, label: string, release: Point) {
  const origin = await main.evaluate(label => (window as NativeHost).__TAURI_INTERNALS__.invoke<Point>(
    'plugin:window|inner_position', { label }), label);
  const tab = await popup.getByRole('tab').boundingBox();
  if (!tab) throw new Error('Missing detached tab bounds');
  const scale = await popup.evaluate(() => devicePixelRatio);
  const x = (release.x - origin.x) / scale - tab.x;
  const y = (release.y - origin.y) / scale - tab.y;
  expect(Math.abs(x - 25)).toBeLessThan(3);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(y).toBeLessThan(tab.height);
  const titlebar = main.locator('.pm-browser-titlebar');
  const target = await titlebar.boundingBox();
  if (!target) throw new Error('Missing main titlebar');
  const host = await main.evaluate(async () => ({
    origin: await (window as NativeHost).__TAURI_INTERNALS__.invoke<Point>('plugin:window|inner_position'),
    scale: devicePixelRatio,
  }));
  await popup.mouse.move(tab.x + x, tab.y + y);
  await popup.mouse.down();
  await popup.mouse.move(tab.x + x + 5, tab.y + y + 55, { steps: 4 });
  const aim = async (x: number, y: number) => {
    const current = await main.evaluate(label => (window as NativeHost).__TAURI_INTERNALS__.invoke<Point>(
      'plugin:window|inner_position', { label }), label);
    const currentScale = await popup.evaluate(() => devicePixelRatio);
    await popup.mouse.move((host.origin.x + x * host.scale - current.x) / currentScale,
      (host.origin.y + y * host.scale - current.y) / currentScale);
  };
  const cloaked = () => main.evaluate(label => (window as NativeHost).__TAURI_INTERNALS__.invoke<boolean>(
    'fixture_tab_cloaked', { windowId: label.slice('browser-tabs-'.length) }), label);
  const preview = titlebar.locator('[data-tab-dock-preview]');
  const hover = async () => {
    await expect(async () => {
      await aim(target.x + 45, target.y + target.height / 2);
      await expect(preview).toBeVisible({ timeout: 300 });
    }).toPass({ timeout: 4000 });
    await expect.poll(cloaked).toBe(true);
  };
  const info = test.info();
  await hover();
  await main.screenshot({ path: info.outputPath('native-dock-sorting.png') });
  await aim(target.x + 260, target.y + 150);
  await expect(preview).toHaveCount(0);
  await expect.poll(cloaked).toBe(false);
  await popup.screenshot({ path: info.outputPath('native-dock-left-strip.png') });
  // Deliver the held mouse to the destination renderer when it crosses back into its client area.
  const session = await main.context().newCDPSession(main);
  const point = { x: target.x + target.width * 0.75, y: target.y + target.height / 2 };
  try {
    await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'left', buttons: 1 });
    await expect(preview).toBeVisible();
    await expect.poll(cloaked).toBe(true);
    await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0 });
  } finally { await session.detach(); }
}

for (const mode of ['local', 'remote']) {
  test(`native ${mode} closes the empty tab window after docking`, async ({}, info) => {
    const endpoint = process.env.BROWSER_TEST_CDP_URL ?? '';
    test.skip(!endpoint, 'Requires the Windows native browser fixture');
    const connection = await chromium.connectOverCDP(endpoint);
    try {
      const context = connection.contexts()[0];
      const main = context.pages().find(page => page.url().includes('-harness.html'));
      if (!main) throw new Error('Missing native browser fixture');
      await main.goto(`http://127.0.0.1:1552/e2e/browser-bookmarks-harness.html?mode=${mode}`);
      const tabs = main.getByRole('tab');
      await expect(tabs).toHaveCount(1);
      const id = await tabs.first().evaluate(tab => tab.id);
      const windows = () => main.evaluate(() =>
        (window as NativeHost).__TAURI_INTERNALS__.invoke<string[]>('plugin:window|get_all_windows'));
      const before = (await windows()).sort();
      const { release, client } = await detachAtScreenEdge(main, mode === 'local');
      await expect.poll(windows).toHaveLength(before.length + 1);
      // WebView2 exposes the new top-level window as a separate CDP target.
      const label = (await windows()).find(name => !before.includes(name));
      if (!label?.startsWith('browser-tabs-')) throw new Error('Missing detached native window');
      const detached = await chromium.connectOverCDP(endpoint);
      try {
        const popup = detached.contexts()[0].pages().find(page => page.url() === `about:blank#${label}`);
        if (!popup) throw new Error('Missing detached tab renderer');
        await expect(popup.getByRole('tab')).toHaveAttribute('id', id);
        const position = () => main.evaluate(label => (window as NativeHost).__TAURI_INTERNALS__.invoke<Point>(
          'plugin:window|inner_position', { label }), label);
        const first = await position();
        await main.mouse.move(390, 240);
        const scale = await main.evaluate(() => devicePixelRatio);
        await expect.poll(async () => {
          const next = await position();
          return Math.max(Math.abs(next.x - first.x - 90 * scale), Math.abs(next.y - first.y - 60 * scale));
        }).toBeLessThan(3);
        await popup.screenshot({ path: info.outputPath('native-following-pointer.png') });
        await main.mouse.move(client.x, client.y, { steps: 8 });
        await main.mouse.up();
        await expect(main.getByRole('tab')).toHaveCount(1);
        await expectBrowserToolbarAligned(main);
        await expectBrowserToolbarAligned(popup);
        await popup.screenshot({ path: info.outputPath('native-detached.png') });
        await dockFromScreenEdge(main, popup, label, release);
        await expect(main.getByRole('tab', { selected: true })).toHaveAttribute('id', id);
        await expect.poll(async () => (await windows()).sort()).toEqual(before);
        await main.screenshot({ path: info.outputPath('native-reattached.png') });
      } finally {
        await detached.close();
      }
    } finally {
      await connection.close();
    }
  });
}
