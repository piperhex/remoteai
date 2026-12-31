// Start Vite with scripts/vite.website-links.config.ts on port 1552. Pass codex_switch_lib_tests.exe
// and optionally a silent MP4 fixture for video decoding and local file preview tests.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { chromium, expect as baseExpect } from '@playwright/test';
import { testBrowserArguments } from '../../../scripts/test-browser.mjs';

const executable = process.argv[2];
if (!executable) throw new Error('Pass the path to codex_switch_lib_tests.exe.');
const file = process.argv[3] && resolve(process.argv[3]);
const video = file && await readFile(file);
const timeout = 15_000;
const clockSampleMs = 450;
const expect = baseExpect.configure({ timeout });
const debugPort = 9537;
const debug = `http://127.0.0.1:${debugPort}`;
const childDebug = `http://127.0.0.1:${debugPort + 1}`;
const harness = 'http://127.0.0.1:1552/e2e/';
let releasePage;
const pendingPage = `<img src="/hold-load"><script>
  const video = document.querySelector('video');
  video.muted = true;
  video.addEventListener('play', () => { video.dataset.attempt = 'play'; }, { once: true });
  video.play().catch(error => { if (error.name !== 'AbortError') video.dataset.attempt = error.name; });
</script>`;

// Silent PCM exercises unmuted playback without making noise on the developer's speakers.
const wav = Buffer.alloc(44 + 32_000 * 30);
wav.write('RIFF'); wav.write('WAVEfmt ', 8); wav.write('data', 36);
for (const [offset, value] of [[4, wav.length - 8], [16, 16], [24, 16_000], [28, 32_000], [40, wav.length - 44]]) {
  wav.writeUInt32LE(value, offset);
}
for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) wav.writeUInt16LE(value, offset);

function serve(request, response) {
  // Keep the first navigation pending so a late load-only replay cannot pass this test.
  if (request.url === '/hold-load') {
    const finish = () => { response.writeHead(204); response.end(); };
    if (releasePage) finish();
    else releasePage = finish;
    return;
  }
  if (video && request.url === '/video.mp4') {
    response.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': video.length });
    response.end(video);
    return;
  }
  if (request.url === '/media.wav') {
    response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length });
    response.end(wav);
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  const frame = request.url.startsWith('/embedded');
  response.end('<!doctype html><meta charset="utf-8"><title>Media test</title>'
    + (frame ? '<audio controls loop src="/media.wav"></audio>'
      : `<video controls loop playsinline src="${video ? '/video.mp4' : '/media.wav'}"></video>`
        + `<iframe allow="autoplay" src="${embedded.origin}/embedded"></iframe>`)
    + `<script>
      addEventListener('pagehide', () => delete document.body.dataset.cached);
      addEventListener('pageshow', e => document.body.dataset.cached = String(e.persisted));
    </script>`
    + (request.url === '/managed-next' ? pendingPage : ''));
}

async function fixture() {
  const server = createServer(serve);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, close() {
    server.closeAllConnections(); server.close();
  } };
}

async function playback(page, paused, count = 2) {
  await expect.poll(async () => Promise.all(page.frames().map(frame =>
    frame.evaluate(() => document.querySelector('video, audio')?.paused)))).toEqual(Array(count).fill(paused));
}

async function play(page, count = 2) {
  await expect.poll(() => page.frames().length).toBe(count);
  for (const frame of page.frames()) {
    const player = frame.locator('video, audio');
    const before = await player.evaluate(media => media.currentTime);
    await player.evaluate(media => media.play());
    await expect.poll(() => player.evaluate((media, time) => Math.abs(media.currentTime - time), before))
      .toBeGreaterThan(0.1);
  }
  await playback(page, false, count);
  if (video) await expect.poll(() => page.locator('video').evaluate(node => node.videoWidth)).toBeGreaterThan(0);
}

function invoke(page, command, args) {
  return page.evaluate(([cmd, params]) => window.__TAURI_INTERNALS__.invoke(cmd, params), [command, args]);
}

function checkMute(page, id, muted, kind = 'provider') {
  return expect.poll(() => invoke(page, 'fixture_tab_muted', { id, kind })).toBe(muted);
}

async function selectedTab(browser) {
  const tab = browser.getByRole('tab', { selected: true });
  return (await tab.getAttribute('id')).slice('tab-'.length);
}

async function checkRestart(view, count = 2) {
  await expect.poll(() => view.frames().length).toBe(count);
  const players = view.frames().map(frame => frame.locator('video, audio'));
  const attempts = await Promise.all(players.map(player => player.evaluate(async media => {
    let attempted = !media.paused;
    media.addEventListener('play', () => { attempted = true; }, { once: true });
    await media.play().catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
    return attempted;
  })));
  assert.deepEqual(attempts, Array(count).fill(true), 'All frames attempted real playback');
  await playback(view, true, count);
  // Native mute and a hidden window alone do not guarantee that decoding has stopped.
  const clocks = () => Promise.all(players.map(player => player.evaluate(media => media.currentTime)));
  const stopped = await clocks();
  await new Promise(resolve => setTimeout(resolve, clockSampleMs));
  assert.deepEqual(await clocks(), stopped, 'Hidden media clocks must stay stopped');
  await playback(view, true, count);
}

async function reloadFrame(view, frame, reload) {
  await Promise.all([
    view.waitForEvent('framenavigated', { predicate: entry => entry === frame, timeout }),
    reload(),
  ]);
  await frame.waitForLoadState('load', { timeout });
}

async function checkNewFrames(view) {
  const add = (frame, url) => frame.evaluate(src => {
    const child = document.createElement('iframe');
    child.allow = 'autoplay';
    child.src = src;
    document.body.append(child);
  }, url);
  const url = embedded.origin + '/embedded?new';
  await add(view.mainFrame(), url);
  await checkRestart(view, 3);
  const child = view.frame({ url });
  assert.ok(child);
  await reloadFrame(view, child, () => child.evaluate(() => location.reload()));
  await checkRestart(view, 3);
  await add(child, site.origin + '/embedded?nested');
  await child.evaluate(() => parent.postMessage('remoteai:allow-browser-media', '*'));
  await checkRestart(view, 4);
  console.log('Hidden new, reloaded and nested cross-origin frames kept their media clocks stopped.');
}

async function checkPendingPage(view, next) {
  await view.waitForURL(next, { waitUntil: 'domcontentloaded', timeout });
  await expect.poll(() => Boolean(releasePage)).toBe(true);
  try {
    await expect.poll(() => view.locator('video').getAttribute('data-attempt')).toBe('play');
    await playback(view, true);
    await checkRestart(view);
    assert.equal(await view.evaluate(() => document.readyState), 'interactive');
    console.log('A hidden page stopped autoplay and replay while its image was still loading.');
  } finally {
    releasePage();
  }
  await view.waitForLoadState('load', { timeout });
}

async function checkHistory(view, url, navigate) {
  await navigate();
  // A back/forward cache restore fires pageshow without another load event.
  await expect.poll(() => view.url()).toBe(url);
  await expect.poll(() => view.evaluate(() => document.body?.dataset.cached)).toBeDefined();
  if (view.frames().length === 1 && await view.evaluate(() => document.body.dataset.cached === 'true')) {
    // Chromium can restore the page without reporting its child targets again over CDP.
    await children.close();
    children = undefined;
    view = await target(url);
  }
  await expect.poll(async () => Promise.all(view.frames().map(frame =>
    frame.evaluate(() => Boolean(document.body?.dataset.cached))))).toEqual([true, true]);
  const restored = await Promise.all(view.frames().map(frame => frame.locator('body').getAttribute('data-cached')));
  console.log(`History navigation to ${url}, pageshow.persisted (main, child)`, restored);
  return view;
}

async function target(url, context) {
  let page;
  await expect.poll(async () => {
    if (!context && !children?.isConnected()) {
      try { children = await chromium.connectOverCDP(childDebug, { timeout: 2000 }); }
      catch { return false; }
    }
    page = (context ?? children.contexts()[0])?.pages().find(entry => entry.url() === url);
    return !!page;
  }).toBe(true);
  return page;
}

async function verifyTray(page, tab, view) {
  await invoke(page, 'fixture_tray', { hidden: true });
  await checkMute(page, tab, true);
  await playback(view, true);
  await checkRestart(view);
  await reloadFrame(view, view.mainFrame(), () => view.evaluate(() => location.reload()));
  await checkRestart(view);
  await invoke(page, 'fixture_tray', { hidden: false });
  await checkMute(page, tab, false);
  await playback(view, true);
  await play(view);
  console.log('Tray close paused both players, blocked a restart and allowed manual replay after restore.');
}

async function verifyDismissal(page, browser, background, active) {
  const nav = page.locator('nav');
  await nav.getByRole('button', { name: 'Coze', exact: true }).click();
  await expect(browser).toBeHidden();
  for (const { view, id } of [background, active]) {
    await checkMute(page, id, true);
    await playback(view, true);
    await checkRestart(view);
  }
  await invoke(page, 'fixture_tray', { hidden: true });
  await invoke(page, 'fixture_tray', { hidden: false });
  await checkMute(page, active.id, true);
  await nav.getByRole('button', { name: '浏览器', exact: true }).click();
  await expect(browser).toBeVisible();
  await checkMute(page, background.id, true);
  await checkMute(page, active.id, false);
  await playback(active.view, true);
  await play(active.view);
  await browser.locator('.pm-browser-tab.active > button:last-child').click();
  await expect.poll(() => active.view.isClosed()).toBe(true);
  await checkMute(page, background.id, false);
  await playback(background.view, true);
  await play(background.view);
}

async function verifyMain(page, mode) {
  await page.goto(`${harness}browser-bookmarks-harness.html?mode=${mode}`);
  const browser = page.locator('.browser-main-page');
  const address = browser.getByLabel('页面地址', { exact: true });
  const visit = async path => {
    const url = site.origin + path;
    await address.fill(url); await address.press('Enter');
    return target(url);
  };
  const first = await visit('/first');
  const firstId = await selectedTab(browser);
  await first.evaluate(() => { document.cookie = 'sample=retained; path=/'; localStorage.probe = 'retained'; });
  await play(first);
  const add = browser.getByRole('button', { name: '新标签页', exact: true });
  await add.click();
  const second = await visit('/second');
  await play(second);
  await playback(first, false);
  await checkMute(page, firstId, false);
  await reloadFrame(first, first.mainFrame(), () => first.evaluate(() => location.reload()));
  await play(first);
  await browser.locator('.pm-browser-tab.active > button:last-child').click();
  await expect.poll(() => second.isClosed()).toBe(true);
  await playback(first, false);
  console.log(`${mode}: closing the active tab destroyed only its own WebView2 target.`);
  await verifyTray(page, firstId, first);
  await add.click();
  const third = await visit('/third');
  await play(third);
  await verifyDismissal(page, browser, { view: first, id: firstId }, { view: third, id: await selectedTab(browser) });
  await browser.locator('.pm-browser-tab.active > button:last-child').click();
  await expect.poll(() => first.isClosed()).toBe(true);
  const next = await visit('/next');
  assert.deepEqual(await next.evaluate(() => [document.cookie, localStorage.probe]), ['sample=retained', 'retained']);
  console.log(`${mode}: media stopped across frames, manual replay worked, cookie and local storage survived.`);
}

async function verifySidebar(page, mode) {
  await page.goto(`${harness}website-tabs-harness.html?mode=${mode}&native=1&origin=${site.origin}`);
  await page.getByRole('link', { name: '使用指南' }).click();
  const browser = page.locator('.website-preview-browser');
  const view = await target(site.origin + '/preview-site/guide');
  const id = await selectedTab(browser);
  await play(view);
  await page.getByRole('button', { name: '打开对话框' }).click();
  const modal = page.getByRole('dialog', { name: '对话框', exact: true });
  await expect(modal).toBeVisible();
  await checkMute(page, id, false);
  await playback(view, false);
  await modal.locator('.ant-modal-close').click();
  await expect(modal).toBeHidden();
  await page.getByRole('button', { name: '最小化详情抽屉' }).click();
  await checkMute(page, id, true);
  await playback(view, true);
  await page.getByRole('button', { name: '恢复预览', exact: true }).click();
  await checkMute(page, id, false);
  await play(view);
  await page.getByRole('button', { name: '关闭详情抽屉' }).click();
  await checkMute(page, id, true);
  await playback(view, true);
  await page.getByRole('button', { name: '切换会话' }).click();
  await expect.poll(() => view.isClosed()).toBe(true);
  console.log(`${mode}: a dialog left playback alone, closing and minimizing the sidebar stopped it.`);
}

async function verifyFile(page, mode) {
  await page.goto(`${harness}browser-bookmarks-harness.html?mode=${mode}`);
  const browser = page.locator('.browser-main-page');
  const address = browser.getByLabel('页面地址', { exact: true });
  await address.fill(file); await address.press('Enter');
  const player = browser.locator('video[data-file-preview-media]');
  await expect(player).toBeVisible();
  const start = () => player.evaluate(async node => { node.loop = true; await node.play(); });
  await start();
  await expect.poll(() => player.evaluate(node => node.videoWidth)).toBeGreaterThan(0);
  await invoke(page, 'fixture_tray', { hidden: true });
  await expect(player).toHaveJSProperty('paused', true);
  await invoke(page, 'fixture_tray', { hidden: false });
  await start();
  await page.locator('nav').getByRole('button', { name: 'Coze', exact: true }).click();
  await expect(player).toHaveJSProperty('paused', true);
  await player.evaluate(node => node.play().catch(() => {}));
  await expect(player).toHaveJSProperty('paused', true);
  await page.locator('nav').getByRole('button', { name: '浏览器', exact: true }).click();
  await expect(player).toHaveJSProperty('paused', true);
  await start();
  const retained = await player.elementHandle();
  await browser.locator('.pm-browser-tab.active > button:last-child').click();
  await expect(player).toHaveCount(0);
  assert.equal(await retained.evaluate(node => node.paused), true);
  await retained.dispose();
  console.log(`${mode}: a local MP4 paused on tray close, browser dismissal and tab removal.`);
}

async function verifyManaged(page) {
  const threadId = 'media-test';
  const request = (command, tabId) => invoke(page, 'codex_gui_browser', { request: { threadId, command, tabId } });
  const url = site.origin + '/managed';
  const { tab } = await request({ action: 'open', url, requestId: randomUUID() });
  let view = await target(url);
  await play(view);
  const place = (visible, suspendMedia) => invoke(page, 'codex_gui_browser_place', { request: {
    threadId, tabId: tab.id, visible, suspendMedia, bounds: { x: 30, y: 30, width: 380, height: 260 },
  } });
  await place(false, false);
  await playback(view, false);
  await place(false, true);
  await checkMute(page, tab.id, true, 'conversation');
  await playback(view, true);
  const next = site.origin + '/managed-next';
  await request({ action: 'navigate', url: next }, tab.id);
  await checkPendingPage(view, next);
  await reloadFrame(view, view.mainFrame(), () => request({ action: 'reload' }, tab.id));
  await checkRestart(view);
  await place(true, false);
  await play(view);
  view = await checkHistory(view, url, () => request({ action: 'back' }, tab.id));
  await play(view);
  await place(false, true);
  await playback(view, true);
  view = await checkHistory(view, next, () => request({ action: 'forward' }, tab.id));
  await checkRestart(view);
  await checkNewFrames(view);
  await place(true, false);
  await checkMute(page, tab.id, false, 'conversation');
  await playback(view, true, 4);
  await play(view, 4);
  await request({ action: 'close' }, tab.id);
  await expect.poll(() => view.isClosed()).toBe(true);
  assert.deepEqual((await request({ action: 'list' })).tabs, []);
  console.log('Closing a conversation tab released the playing WebView2 target and the registry entry.');
}

assert.equal((await fetch(harness + 'website-tabs-harness.html')).status, 200);
for (const endpoint of [debug, childDebug]) {
  assert.equal(await fetch(endpoint + '/json/version').then(() => true, () => false), false, 'Debug port in use');
}
const embedded = await fixture(), site = await fixture();
const env = { ...process.env,
  BROWSER_TEST_IDENTIFIER: 'dev.codex.switch.open-test.browser-media',
  DESKTOP_OPEN_TEST_PORT: new URL(harness).port,
  BROWSER_TEST_DEBUG_PORT: String(debugPort),
  BROWSER_TEST_CHILD_DEBUG_PORT: String(debugPort + 1),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' '),
};
delete env.WEBVIEW2_USER_DATA_FOLDER;
const native = spawn(executable, ['provider_browser::automation::tests::opens_conversation_browser',
  '--ignored', '--nocapture', '--exact'], { windowsHide: true, stdio: 'inherit', env });
let browser, children;
try {
  await expect.poll(() => fetch(debug + '/json/version').then(response => response.ok, () => false),
    { timeout: 60_000 }).toBe(true);
  browser = await chromium.connectOverCDP(debug);
  const context = browser.contexts()[0];
  const entry = 'website-tabs-harness.html?mode=local&native=1&origin=http://127.0.0.1:1553';
  const page = await target(harness + entry, context);
  await verifyManaged(page);
  for (const mode of ['local', 'remote']) {
    await verifyMain(page, mode);
    await verifySidebar(page, mode);
    if (file) await verifyFile(page, mode);
  }
} finally {
  await children?.close(); await browser?.close();
  native.kill();
  site.close(); embedded.close();
}
