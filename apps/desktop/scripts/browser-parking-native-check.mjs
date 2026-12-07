import { expect } from '@playwright/test';

// CDP clicks bypass Windows hit testing. Ask the native fixture which HWND receives the same
// sidebar point before creation, while the preview covers it, after parking, and after closure.
export async function verifyPreviewParking(page, origin, capture) {
  const call = (name, args = {}) => page.evaluate(([cmd, params]) =>
    window.__TAURI_INTERNALS__.invoke(cmd, params), [name, args]);
  const hit = () => call('fixture_hit_target');
  const shell = await hit();
  const browserPage = page.locator('.browser-main-page');
  const menu = page.locator('.sidebar-tabs');
  await expect(browserPage).toBeHidden();
  const threadId = 'parking-regression';
  const browser = (command, tabId) => call('codex_gui_browser', { request: { threadId, tabId, command } });
  const open = () => browser({ action: 'open', requestId: 'parking-preview', url: origin, destination: 'agentHub' });
  const { tab } = await openWhileMinimized(call, open);
  const place = visible => call('codex_gui_browser_place', { request: { threadId, tabId: tab.id, visible,
    bounds: { x: 0, y: 0, width: 400, height: 400 } } });
  try {
    await expect.poll(hit).toBe(shell);
    for (let round = 0; round < 2; round++) {
      await place(true);
      await expect.poll(hit).not.toBe(shell);
      await place(false);
      await expect.poll(hit).toBe(shell);
    }
    await expect.poll(async () => {
      const { result } = await browser({ action: 'screenshot' }, tab.id);
      return page.evaluate(async image => {
        const bytes = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
        const blob = new Blob([bytes], { type: image.mimeType });
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        // The navigation fixture has dark heading text against a pale body.
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let light = false, dark = false;
        for (let i = 0; i < pixels.length; i += 4) {
          light ||= pixels[i] > 230;
          dark ||= pixels[i] < 100;
          if (light && dark) break;
        }
        return light && dark && Math.abs(canvas.width / canvas.height - 1000 / 700) < 0.01;
      }, result.image);
    }, { timeout: 15_000 }).toBe(true);
    await menu.getByRole('button', { name: '浏览器', exact: true }).click();
    await expect(browserPage).toBeVisible();
    await capture();
    await menu.getByRole('button', { name: 'Agent Hub', exact: true }).click();
    await expect(browserPage).toBeHidden();
    await place(true);
    await expect.poll(hit).not.toBe(shell);
  } finally {
    await browser({ action: 'close' }, tab.id);
  }
  await expect.poll(hit).toBe(shell);
}

async function openWhileMinimized(call, open) {
  const setMinimized = minimized => call('fixture_set_minimized', { minimized });
  const minimized = () => call('plugin:window|is_minimized');
  try {
    await setMinimized(true);
    await expect.poll(minimized).toBe(true);
    return await open();
  } finally {
    await setMinimized(false);
    await expect.poll(minimized).toBe(false);
  }
}
