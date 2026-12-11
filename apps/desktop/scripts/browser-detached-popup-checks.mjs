import { chromium, expect as baseExpect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertLive } from './browser-native-popup-checks.mjs';

const expect = baseExpect.configure({ timeout: 15_000 });
const settingsMenu = '.browser-bookmark-settings-popup';
const regionCapture = fileURLToPath(new URL('./browser-popup-screenshot.ps1', import.meta.url));

export async function capture(main, label, file) {
  const bounds = await main.evaluate(async label => {
    const { invoke } = window.__TAURI_INTERNALS__;
    return { ...await invoke('plugin:window|inner_position', { label }),
      ...await invoke('plugin:window|inner_size', { label }) };
  }, label);
  execFileSync('powershell', ['-NoProfile', '-File', regionCapture, bounds.x, bounds.y, bounds.width,
    bounds.height, fileURLToPath(file)], { windowsHide: true });
}

export async function detachSelectedTab(main, targets) {
  const tab = main.getByRole('tab', { selected: true });
  const tabId = await tab.getAttribute('id');
  await tab.hover({ position: { x: 25, y: 10 } });
  await main.mouse.down();
  await main.mouse.move(460, 160, { steps: 10 });
  const shell = () => targets().then(items => items.find(item => item.url.startsWith('about:blank#browser-tabs-')));
  try { await expect.poll(shell).toBeTruthy(); }
  finally { await main.mouse.up(); }
  return { tabId, label: new URL((await shell()).url).hash.slice(1) };
}

async function centerFixture(main, label) {
  await main.evaluate(async label => {
    const { invoke } = window.__TAURI_INTERNALS__;
    const { workArea, scaleFactor } = await invoke('plugin:window|current_monitor', { label });
    const size = await invoke('plugin:window|inner_size', { label });
    const position = {
      x: Math.round((workArea.position.x + (workArea.size.width - size.width) / 2) / scaleFactor),
      y: Math.round((workArea.position.y + (workArea.size.height - size.height) / 2) / scaleFactor),
    };
    await invoke('browser_position_tab_window', { windowId: label.slice('browser-tabs-'.length), position });
  }, label);
}

/** Exercise the real tab transfer, the owned popup, and the retained WebView2 controller together. */
export async function verifyDetachedPopups({ main, child, rootPopup, endpoint, output, scenario }) {
  const draft = child.getByLabel('page-draft');
  await draft.fill('独立窗口中的输入');
  const identity = await child.evaluate(() => window.pageIdentity);
  const targets = () => fetch(endpoint + '/json/list').then(response => response.json());
  const { tabId, label } = await detachSelectedTab(main, targets);
  const otherOverlay = () => targets().then(items => items.find(item =>
    item.url.startsWith('about:blank#remoteai-browser-overlay-') && item.url !== rootPopup.url()));
  await expect.poll(otherOverlay).toBeTruthy();
  const overlayUrl = (await otherOverlay()).url;
  // WebView2 can expose owned windows only to a fresh debugging connection.
  const connection = await chromium.connectOverCDP(endpoint);
  try {
    const pages = connection.contexts().flatMap(context => context.pages());
    const detached = pages.find(page => page.url() === 'about:blank#' + label);
    const popup = pages.find(page => page.url() === overlayUrl);
    await expect(detached.getByRole('tab', { selected: true })).toHaveAttribute('id', tabId);
    await centerFixture(main, label);
    await detached.bringToFront();
    await detached.getByRole('button', { name: '浏览器设置', exact: true }).click();
    await expect(popup.locator(settingsMenu)).toBeVisible();
    await expect(rootPopup.locator(settingsMenu)).toBeHidden();
    await assertLive({ main: detached, child });
    await capture(main, label, new URL(scenario + '-detached-settings.png', output));
    await popup.getByRole('button', { name: '所有书签', exact: true }).hover();
    await expect(popup.locator('.browser-settings-submenu-popup')).toBeVisible();
    await assertLive({ main: detached, child });
    await capture(main, label, new URL(scenario + '-detached-submenu.png', output));
    await draft.click();
    await expect(popup.locator(settingsMenu)).toBeHidden();
    await detached.locator('.browser-bookmark-star').click();
    const editor = popup.getByRole('dialog', { name: '编辑书签', exact: true });
    await expect(editor.getByRole('textbox').first()).toBeFocused();
    await editor.getByRole('textbox').first().fill('独立窗口书签');
    await assertLive({ main: detached, child });
    await capture(main, label, new URL(scenario + '-detached-bookmark.png', output));
    await editor.getByRole('button', { name: /取\s*消/ }).click();
    await expect(editor).toBeHidden();
    await expect(draft).toHaveValue('独立窗口中的输入');
    expect(await child.evaluate(() => window.pageIdentity)).toBe(identity);
    await detached.getByRole('tab').locator('..').getByRole('button', { name: /关闭/ }).click();
    await expect.poll(otherOverlay).toBeFalsy();
    await main.getByRole('button', { name: '浏览器设置', exact: true }).click();
    await expect(rootPopup.locator(settingsMenu)).toBeVisible();
    await main.getByRole('button', { name: '浏览器设置', exact: true }).click();
  } finally { await connection.close(); }
}
