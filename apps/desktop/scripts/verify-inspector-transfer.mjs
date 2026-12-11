import { mkdir } from 'node:fs/promises';
import { chromium, expect as baseExpect } from '@playwright/test';
import { capture, detachSelectedTab } from './browser-detached-popup-checks.mjs';
import { inspectorWindow } from './verify-inspector-fullscreen.mjs';

const expect = baseExpect.configure({ timeout: 15_000 });
const endpoint = 'http://127.0.0.1:9343';
const output = new URL('../../../.codex-tmp/inspector-transfer/', import.meta.url);
const targets = () => fetch(endpoint + '/json/list').then(response => response.json());

async function checkPlacement(main, host, label, original) {
  const rect = await host.locator('.browser-inspector-native:visible').boundingBox();
  const toolbar = await host.locator('.browser-inspector-toolbar:visible').boundingBox();
  expect(rect.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height - 1);
  const origin = await main.evaluate(label =>
    window.__TAURI_INTERNALS__.invoke('plugin:window|inner_position', { label }), label);
  const scale = await host.evaluate(() => devicePixelRatio);
  const expected = { x: origin.x + rect.x * scale, y: origin.y + rect.y * scale,
    width: rect.width * scale, height: rect.height * scale };
  await expect(async () => {
    const native = await inspectorWindow('-InspectorHandle', String(original.handle), '-Geometry');
    expect(native.visible).toBe(true);
    expect(native.placement.parent === original.placement.parent).toBe(label === 'main');
    expect(Math.abs(native.placement.rendererTop - expected.y), 'first row of DevTools').toBeLessThanOrEqual(1);
    for (const [key, value] of Object.entries(expected)) {
      expect(Math.abs(native.placement[key] - value), key).toBeLessThanOrEqual(1);
    }
  }).toPass({ timeout: 15_000 });
}

async function returnTab(main, popup) {
  const tab = popup.getByRole('tab', { selected: true });
  await tab.hover({ position: { x: 25, y: 10 } });
  const box = await tab.boundingBox();
  await popup.mouse.down();
  await popup.mouse.move(box.x + 30, box.y + 70, { steps: 6 });
  const target = await main.locator('.pm-browser-titlebar').boundingBox();
  const point = { x: target.x + 40, y: target.y + target.height / 2, button: 'left' };
  const input = await main.context().newCDPSession(main);
  try {
    await input.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, buttons: 1 });
    await expect(main.locator('[data-tab-dock-preview]')).toBeVisible();
    await input.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, buttons: 0 });
  } finally { await input.detach(); }
}

async function withDetachedTab(main, check) {
  await mkdir(output, { recursive: true });
  const { label, tabId } = await detachSelectedTab(main, targets);
  const connection = await chromium.connectOverCDP(endpoint);
  try {
    const popup = connection.contexts()[0].pages().find(page => page.url() === 'about:blank#' + label);
    await expect(popup.getByRole('tab', { selected: true })).toHaveAttribute('id', tabId);
    await check({ popup, label, tabId });
  } finally { await connection.close(); }
}

export async function verifyInspectorTransfer(main, child) {
  const dock = await main.locator('.browser-inspector-layout:visible').getAttribute('data-dock');
  const mode = new URL(main.url()).searchParams.get('mode');
  const prefix = `windows-${mode}-${dock}`;
  const draft = child.getByRole('textbox', { name: 'draft' });
  const edited = 'Retained input';
  await draft.fill(edited);
  const original = await inspectorWindow('-Geometry');
  await withDetachedTab(main, async ({ popup, label, tabId }) => {
    await expect(popup.locator('.browser-inspector-layout:visible')).toHaveAttribute('data-dock', dock);
    await expect(main.locator('.browser-inspector-panel')).toHaveCount(0);
    // A late cleanup from the source must not hide or reposition the destination inspector.
    await main.evaluate(id => window.__TAURI_INTERNALS__.invoke('browser_inspector', { request: {
      kind: 'provider', id: id.replace(/^tab-/, ''), command: { action: 'place', dock: 'right',
        visible: false, bounds: { x: 0, y: 0, width: 1, height: 1 } },
    } }), tabId);
    await checkPlacement(main, popup, label, original);
    await capture(main, label, new URL(`${prefix}-detached.png`, output));
    // Expose the original shell to desktop capture without covering any orphaned child there.
    const showPopup = visible => main.evaluate(([label, visible]) =>
      window.__TAURI_INTERNALS__.invoke('browser_tab_drag_visibility',
        { windowId: label.slice('browser-tabs-'.length), visible }), [label, visible]);
    await showPopup(false);
    try { await capture(main, 'main', new URL(`${prefix}-source.png`, output)); }
    finally { await showPopup(true); }
    await returnTab(main, popup);
    await expect(main.getByRole('tab', { selected: true })).toHaveAttribute('id', tabId);
    await expect.poll(targets).not.toContainEqual(expect.objectContaining({ url: 'about:blank#' + label }));
    await expect(main.locator('.browser-inspector-layout:visible')).toHaveAttribute('data-dock', dock);
    await checkPlacement(main, main, 'main', original);
    await expect(draft).toHaveValue(edited);
    await main.mouse.move(5, 250);
    await capture(main, 'main', new URL(`${prefix}-returned.png`, output));
  });
}

async function expectPageSize(child, surface) {
  await expect.poll(async () => {
    const box = await surface.boundingBox();
    const [width, height] = await child.evaluate(() => [innerWidth, innerHeight]);
    return Math.max(Math.abs(width - box.width), Math.abs(height - box.height));
  }).toBeLessThanOrEqual(2);
}

export async function verifyDetachedInspectorClose(main, child) {
  await expect(main.locator('.browser-inspector-panel')).toHaveCount(0);
  const mode = new URL(main.url()).searchParams.get('mode');
  const draft = child.getByRole('textbox', { name: 'draft' });
  await child.addStyleTag({ content: 'input[aria-label="draft"] { position: fixed; bottom: 1em; right: 1em; }' });
  await draft.fill('Retained input');
  await withDetachedTab(main, async ({ popup, label, tabId }) => {
    const surface = popup.locator('.pm-browser-surface:visible');
    const full = await surface.boundingBox();
    const panel = popup.locator('.browser-inspector-panel');
    for (const dock of ['right', 'bottom']) {
      const prefix = `windows-${mode}-detached-${dock}`;
      await main.evaluate(tabId => window.__TAURI_INTERNALS__.invoke('open_inspector_fixture', { request: {
        kind: 'provider', id: tabId.replace(/^tab-/, ''), command: { action: 'status' },
      } }), tabId);
      await expect(panel).toBeVisible();
      if (dock === 'bottom') await panel.getByRole('group').getByRole('button').nth(1).click();
      const dimension = dock === 'right' ? 'width' : 'height';
      await expect.poll(async () => (await surface.boundingBox())[dimension]).toBeLessThan(full[dimension]);
      await expectPageSize(child, surface);
      await capture(main, label, new URL(`${prefix}-open.png`, output));
      await panel.locator('.browser-inspector-toolbar button').last().click();
      await expect(panel).toHaveCount(0);
      await expect.poll(() => surface.boundingBox()).toEqual(full);
      await expectPageSize(child, surface);
      await draft.click();
      await expect(draft).toBeFocused();
      await expect(draft).toHaveValue('Retained input');
      await capture(main, label, new URL(`${prefix}-closed.png`, output));
    }
    await returnTab(main, popup);
    await expect(main.getByRole('tab', { selected: true })).toHaveAttribute('id', tabId);
  });
}
