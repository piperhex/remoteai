import { readFile, writeFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { readMenu, select } from './browser-page-menu-native-checks.mjs';

async function checkImage(page, captured, color) {
  expect(captured.structuredContent.error).toBeUndefined();
  expect(captured.isError).toBe(false);
  const { screenshot } = captured.structuredContent.result;
  const image = captured.content.find(part => part.type === 'image');
  const data = Buffer.from(image.data, 'base64');
  expect((await readFile(screenshot.path)).equals(data)).toBe(true);
  const { pixels, size } = await page.evaluate(async image => {
    const bitmap = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + image)).blob());
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(bitmap, Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2), 1, 1, 0, 0, 1, 1);
    return { pixels: Array.from(ctx.getImageData(0, 0, 1, 1).data), size: [bitmap.width, bitmap.height] };
  }, image.data);
  color.forEach((channel, index) => expect(Math.abs(pixels[index] - channel)).toBeLessThan(5));
  return { data, size };
}

async function quoteTab(page, child, pid) {
  const quote = page.getByTestId('page-quote');
  const previous = await quote.count() ? await quote.getAttribute('data-tab-id') : null;
  await child.locator('#page-target').click({ button: 'right' });
  expect((await readMenu(pid)).items[0]).toBe('引用网页');
  select(pid, 0);
  await expect(quote).toHaveAttribute('data-tab-id', /.+/);
  if (previous) await expect(quote).not.toHaveAttribute('data-tab-id', previous);
  return quote.getAttribute('data-tab-id');
}

export async function verifyReferenceCapture({ page, child, pid, output, label }) {
  const threadId = 'page-menu-' + new URL(page.url()).searchParams.get('mode');
  const tabSelector = '#' + await page.getByRole('tab', { selected: true }).getAttribute('id');
  const visible = () => page.evaluate(id => window.__TAURI_INTERNALS__.invoke('manual_tab_visible', { id }),
    tabSelector.slice('#tab-'.length));
  await child.locator('#input-target').fill('manually edited');
  const tabId = await quoteTab(page, child, pid);
  const otherQuote = await quoteTab(page, child, pid);
  const screenshot = tabId => page.evaluate(params => window.__TAURI_INTERNALS__.invoke('browser_capture_tool', { params }),
    { name: 'gui_browser_use', arguments: { threadId, tabId, command: { action: 'screenshot' } },
      _meta: { 'x-codex-turn-metadata': { thread_id: threadId } } });

  // Replace the center of this document with a marker that a new tab at the same URL cannot reproduce.
  const documentStart = await child.evaluate(() => {
    const element = document.createElement('div');
    element.id = 'capture-marker';
    element.style.cssText = 'position:fixed;inset:40%;background:rgb(31,159,83);pointer-events:none;z-index:9999';
    document.body.append(element);
    return performance.timeOrigin;
  });
  let viewport;
  for (const state of ['foreground', 'background', 'restored']) {
    if (state === 'background') {
      await page.getByRole('button', { name: '打开网页', exact: true }).click();
      await expect(page.locator(tabSelector)).toHaveAttribute('aria-selected', 'false');
      await expect.poll(visible).toBe(false);
      await page.getByRole('textbox', { name: '消息', exact: true }).click();
      await child.locator('#capture-marker').evaluate(node => { node.style.background = 'rgb(173,61,111)'; });
    }
    if (state === 'restored') await page.locator(tabSelector).click();
    await expect.poll(visible).toBe(state !== 'background');
    const color = state === 'foreground' ? [31, 159, 83] : [173, 61, 111];
    const targets = state === 'background' ? [tabId, otherQuote] : [tabId];
    const [{ data, size }] = await Promise.all(targets.map(async id => checkImage(page, await screenshot(id), color)));
    viewport ??= size;
    expect(size).toEqual(viewport);
    expect(await visible()).toBe(state !== 'background');
    if (state === 'background') {
      await expect(page.locator(tabSelector)).toHaveAttribute('aria-selected', 'false');
      await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeFocused();
      await writeFile(output + '/' + label + '-quoted-background.jpg', data);
    }
  }
  expect(await child.evaluate(() => performance.timeOrigin)).toBe(documentStart);
  await expect(child.locator('#input-target')).toHaveValue('manually edited');
}
