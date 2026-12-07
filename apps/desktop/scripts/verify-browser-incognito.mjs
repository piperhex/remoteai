// Run against the isolated provider_browser::data_smoke::opens_browser_data WebView2 fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { connectBrowserOverlay } from './browser-data-test-menu.mjs';

const evidence = fileURLToPath(new URL('../../../.codex-tmp/browser-incognito/', import.meta.url));
await mkdir(evidence, { recursive: true });
const reports = new Map();
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/report') {
    reports.set(url.searchParams.get('page'), [url.searchParams.get('cookie'), url.searchParams.get('storage')]);
    res.end(); return;
  }
  const path = url.pathname;
  const write = path.endsWith('/regular') ? 'regular' : path.endsWith('/private') ? 'private' : '';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!DOCTYPE html><title>${path}</title><a href="child" target="_blank">Open child tab</a>
    <script>
      const state = {page: location.pathname, cookie: document.cookie, storage: localStorage.getItem('scope') || ''};
      fetch('/report?' + new URLSearchParams(state));
      const value = ${JSON.stringify(write)};
      if (value) {document.cookie = 'scope=' + value + '; path=/'; localStorage.setItem('scope', value);}
      if (value === 'private') setTimeout(() => document.querySelector('a').click(), 800);
    </script>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = 'http://127.0.0.1:9355';
const host = await chromium.connectOverCDP(endpoint);
const page = host.contexts().flatMap(context => context.pages()).find(page => page.url().includes('browser-data-harness'));
assert.ok(page, 'Open the native browser data fixture first.');
const base = 'http://127.0.0.1:' + server.address().port;
const visit = async path => {
  const field = page.getByRole('combobox');
  await field.fill(base + path); await field.press('Enter');
  await expect.poll(() => reports.has(path), { timeout: 20000 }).toBe(true);
};
const chrome = page.locator('.pm-browser-toolbar');
async function shot(mode, state) {
  const strip = await page.locator('.pm-browser-titlebar').boundingBox(), bar = await chrome.boundingBox();
  await page.screenshot({ path: evidence + mode + '-' + state + '.png',
    clip: { x: 0, y: strip.y, width: bar.width, height: bar.y + bar.height - strip.y + 2 } });
}
async function chooseMode(trigger, choice, capture) {
  await page.getByRole('button', { name: trigger, exact: true }).click();
  const overlay = await connectBrowserOverlay(endpoint);
  try {
    const menu = overlay.popup.getByRole('menu', { name: trigger, exact: true });
    await expect(menu).toBeVisible();
    const item = menu.getByRole('menuitem', { name: choice, exact: true });
    if (capture) {
      await menu.press('Escape');
      const button = page.getByRole('button', { name: trigger, exact: true });
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      await button.click();
      await expect(item).toBeVisible();
      // Ant's enter animation scales the menu. Wait for its final box before cropping the two WebViews.
      await item.click({ trial: true });
      const bounds = await menu.boundingBox();
      const toolbar = await chrome.boundingBox();
      const clip = { x: 0, y: 0, width: toolbar.width,
        height: Math.ceil(Math.max(toolbar.y + toolbar.height, bounds.y + bounds.height) + 16) };
      await page.screenshot({ path: evidence + capture + '-chrome.png', clip });
      await overlay.popup.screenshot({ path: evidence + capture + '-menu.png', clip, omitBackground: true });
    }
    await item.click();
  } finally { await overlay.connection.close(); }
}
async function createPrivate(mode, capture) {
  await page.getByRole('button', { name: '浏览器设置', exact: true }).click();
  const overlay = await connectBrowserOverlay(endpoint);
  try {
    const panel = overlay.popup.locator('.browser-bookmark-settings');
    const add = panel.getByRole('button', { name: '新建无痕标签页', exact: true });
    await expect(add).toBeVisible();
    const next = add.locator('xpath=following-sibling::*[1]');
    await expect(next).toHaveText('添加书签');
    if (capture) await panel.screenshot({ path: evidence + mode + '-settings.png' });
    await add.click();
  } finally { await overlay.connection.close(); }
  await expect(chrome.getByText('无痕模式', { exact: true })).toBeVisible();
}
try {
  for (const mode of ['local', 'remote']) {
    await page.goto('http://127.0.0.1:1572/e2e/browser-data-harness.html?mode=' + mode
      + (mode === 'remote' ? '&dark=1&font=20' : ''));
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(1);
    await visit('/' + mode + '/regular');
    await createPrivate(mode, true);
    await expect(tabs).toHaveCount(2);
    await visit('/' + mode + '/private');
    assert.deepEqual(reports.get('/' + mode + '/private'), ['', '']);
    await expect(tabs).toHaveCount(3);
    await expect.poll(() => reports.get('/' + mode + '/child')).toEqual(['scope=private', 'private']);
    await expect(chrome.getByText('无痕模式')).toBeVisible();
    await shot(mode, 'inherited-private-tab');
    await chooseMode('新标签页', '新建无痕标签页', mode + '-new');
    await expect(tabs).toHaveCount(4);
    await chooseMode('无痕模式', '关闭无痕模式', mode + '-exit');
    await expect(tabs).toHaveCount(3);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await tabs.last().click();
    await chooseMode('新标签页', '新建普通标签页');
    await expect(tabs).toHaveCount(4);
    await expect(chrome.getByText('无痕模式')).toHaveCount(0);
    await tabs.last().locator('..').getByRole('button').click();
    await chooseMode('无痕模式', '关闭无痕模式');
    await expect(tabs).toHaveCount(2);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await expect(chrome.getByText('无痕模式')).toHaveCount(0);
    await visit('/' + mode + '/regular-check');
    assert.deepEqual(reports.get('/' + mode + '/regular-check'), ['scope=regular', 'regular']);
    await shot(mode, 'regular-tab');
    await expect.poll(() => page.evaluate(mode => localStorage.getItem('remoteai:browser-data:browser-data-' + mode),
      mode)).toContain('/regular-check');
    const history = await page.evaluate(mode => localStorage.getItem('remoteai:browser-data:browser-data-' + mode), mode);
    assert.ok(!history.includes('/private') && !history.includes('/child'));
    await tabs.last().click();
    await expect(chrome.getByText('无痕模式')).toBeVisible();
    await chooseMode('无痕模式', '关闭无痕模式');
    await expect(tabs).toHaveCount(1);
    await createPrivate(mode, false);
    await visit('/' + mode + '/fresh');
    assert.deepEqual(reports.get('/' + mode + '/fresh'), ['', '']);
    await tabs.first().locator('..').getByRole('button').click();
    await chooseMode('无痕模式', '关闭无痕模式');
    await expect(tabs).toHaveCount(1);
    await expect(chrome.getByText('无痕模式')).toHaveCount(0);
    await expect(page.getByRole('combobox')).toHaveValue('');
    await page.getByRole('button', { name: '新标签页', exact: true }).click();
    await expect(tabs).toHaveCount(2);
    await expect(chrome.getByText('无痕模式')).toHaveCount(0);
    console.log(mode + ' passed same-window inheritance, storage isolation, history and session disposal');
  }
} finally { await host.close(); server.close(); }
