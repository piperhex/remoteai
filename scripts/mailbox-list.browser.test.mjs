import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, loadConfigFromFile } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from './test-browser.mjs';

const url = 'http://localhost/mailbox-list';
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
  html,body,#root { height:100%; margin:0 }
  body { font:14px/1.45 system-ui; --ink:#111; --card:white; --green:green; --muted:gray }
</style><body><div id="root"></div></body></html>`;

async function fixture() {
  const entry = fileURLToPath(new URL('./fixtures/mailbox-list.tsx', import.meta.url));
  // Use the desktop resolver for workspace packages on Windows, including a fresh npm install.
  const config = fileURLToPath(new URL('../apps/desktop/scripts/vite.config.ts', import.meta.url));
  const desktop = await loadConfigFromFile({ command: 'build', mode: 'production' }, config);
  const [result] = await build({
    configFile: false, resolve: desktop.config.resolve, plugins: [react()], logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { lib: { entry, name: 'mail', formats: ['iife'] }, write: false },
  });
  return {
    js: result.output.find(item => item.type === 'chunk').code,
    css: result.output.find(item => item.fileName.endsWith('.css')).source,
  };
}

async function settle(page) {
  await page.evaluate(() => new Promise(done =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
}

async function sample(page) {
  await settle(page);
  const status = await page.evaluate(() => {
    const list = document.querySelector('.mail-list');
    const view = list.getBoundingClientRect();
    const all = [...list.querySelectorAll('[data-mail-index]')];
    const visible = all.filter(item => {
      const bounds = item.getBoundingClientRect();
      return bounds.bottom > view.top && bounds.top < view.bottom;
    });
    return {
      mounted: all.length, reported: box.range(),
      actual: [+visible[0].dataset.mailIndex, +visible.at(-1).dataset.mailIndex + 1],
      first: visible[0].querySelector('.mail-summary-subject').textContent,
      top: visible[0].getBoundingClientRect().top - view.top,
    };
  });
  assert.deepEqual(status.reported, status.actual);
  assert(status.mounted < 65, `unbounded row count: ${status.mounted}`);
  return status;
}

async function continuousScroll(page) {
  // Advance before ResizeObserver delivery so a pending measurement cannot undo the next frame.
  const distance = await page.locator('.mail-list').evaluate(async list => {
    const start = list.scrollTop;
    for (let i = 0; i < 15; i++) {
      list.scrollTop += 40;
      await new Promise(requestAnimationFrame);
    }
    return list.scrollTop - start;
  });
  assert.equal(distance, 600);
  await sample(page);
}

async function hideAndResume(page) {
  const before = await sample(page);
  const hidden = await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    const current = box.range();
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
    return current;
  });
  assert.deepEqual(hidden, [0, 0]);
  assert.deepEqual((await sample(page)).reported, before.reported);
}

async function coldStart(page, width) {
  await page.setViewportSize({ width, height: 800 });
  await page.evaluate(() => {
    window.welcome = false;
    new MutationObserver(changes => {
      if (changes.some(change => [...change.addedNodes].some(node =>
        node.matches?.('.mail-welcome') || node.querySelector?.('.mail-welcome')))) window.welcome = true;
    }).observe(document.body, { childList: true, subtree: true });
    window.box = mail.mount(30, { cold: true });
  });
  const placeholder = page.locator('.mail-list-skeleton');
  await placeholder.waitFor();
  assert.equal(await placeholder.locator('> div').count(), 6);
  assert.equal(await placeholder.getAttribute('aria-hidden'), 'true');
  const start = await placeholder.boundingBox();
  await page.evaluate(() => box.directory());
  await page.locator('.mail-workspace:not(.mail-directory-skeleton) .mail-list-skeleton').waitFor();
  if (width > 860) assert.deepEqual(await placeholder.boundingBox(), start);
  assert.equal(await page.evaluate(() => window.welcome), false);
  await page.evaluate(() => box.first());
  const first = page.locator('.mail-row').first();
  await first.waitFor();
  assert.equal(await placeholder.count(), 0);
  await page.evaluate(() => { void box.refresh(); });
  await page.locator('.mail-page-status').waitFor();
  assert.equal(await placeholder.count(), 0);
  assert(await first.isEnabled());
  await page.evaluate(() => box.resolve());
}

async function longList(page, width) {
  await page.setViewportSize({ width, height: 800 });
  await page.evaluate(() => { window.box = mail.mount(3000); });
  const rows = page.locator('[data-mail-index]');
  await rows.first().waitFor();
  assert.equal(await rows.first().getAttribute('aria-setsize'), '3000');
  assert.equal((await sample(page)).actual[0], 0);
  const date = rows.first().locator('time');
  const chinese = await date.textContent();
  await page.evaluate(() => mail.language('en'));
  await settle(page);
  assert.notEqual(await date.textContent(), chinese);
  await page.evaluate(() => mail.language('zh'));
  const list = page.locator('.mail-list');
  await continuousScroll(page);
  await hideAndResume(page);
  await list.hover();
  await page.mouse.wheel(0, 30000);
  await page.waitForFunction(() => box.range()[0] > 200);
  const anchor = await sample(page);
  const chosen = page.locator(`[data-mail-index="${anchor.actual[0] + 2}"] button`);
  await chosen.click();
  await page.locator('.mail-reader h2').waitFor();
  if (width < 920) assert.deepEqual(await page.evaluate(() => box.range()), [0, 0]);
  await page.locator('.mail-reader .mail-icon, .mail-heading .mail-icon').first().click();
  await page.locator('.mail-reader').waitFor({ state: 'detached' });
  assert(await chosen.evaluate(row => document.activeElement === row));
  const returned = await sample(page);
  assert.equal(returned.first, anchor.first);
  assert(Math.abs(returned.top - anchor.top) <= 1);

  await page.evaluate(() => box.select('Sent'));
  assert.equal((await sample(page)).actual[0], 0);
  await page.evaluate(() => box.select('INBOX'));
  assert.equal((await sample(page)).first, anchor.first);
  await page.evaluate(() => box.prepend());
  assert.equal((await sample(page)).first, anchor.first);
  await resizeAndNavigate(page, width, anchor);
}

async function readerResize(page, width) {
  await page.setViewportSize({ width, height: 800 });
  await page.evaluate(() => { window.box = mail.mount(3000); });
  const list = page.locator('.mail-list');
  await list.evaluate(el => { el.scrollTop = 20000; });
  const index = (await sample(page)).actual[1] - 2;
  const chosen = page.locator(`[data-mail-index="${index}"] button`);
  await chosen.click();
  await page.locator('.mail-reader h2').waitFor();
  await page.setViewportSize({ width, height: 320 });
  await page.locator('.mail-reader .mail-icon, .mail-heading .mail-icon').first().click();
  await page.locator('.mail-reader').waitFor({ state: 'detached' });
  const returned = await sample(page);
  assert(returned.actual[0] <= index && returned.actual[1] > index);
  assert(await chosen.evaluate(row => document.activeElement === row));
}

async function historyRefresh(page, width) {
  await page.setViewportSize({ width, height: 800 });
  await page.evaluate(() => { window.box = mail.mount(3000); });
  const list = page.locator('.mail-list');
  await list.evaluate(el => { el.scrollTop = 20000; });
  const original = await sample(page);
  await page.evaluate(index => box.reloadWithout(index), original.actual[0] - 2);
  await page.waitForFunction(() => box.pages.length === 3);
  const retained = await sample(page);
  assert.equal(retained.first, original.first);
  await page.evaluate(() => box.resolve());
  await page.waitForFunction(index => box.range()[0] === index - 1, original.actual[0]);
  const refreshed = await sample(page);
  assert.equal(refreshed.first, original.first);
  assert(Math.abs(refreshed.top - original.top) <= 1);
  assert.equal(await page.evaluate(() => box.pages.length), 3);
}

async function resizeAndNavigate(page, width, anchor) {
  const list = page.locator('.mail-list');
  await page.evaluate(() => {
    document.body.style.fontSize = '22px';
    document.body.style.setProperty('--app-font-scale', '1.57');
  });
  assert.equal((await sample(page)).first, anchor.first);
  await page.setViewportSize({ width: width === 390 ? 1280 : 390, height: 800 });
  const resized = await sample(page);
  assert.equal(resized.first, anchor.first);
  await page.locator(`[data-mail-index="${resized.actual[0] + 1}"] button`).focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.activeElement?.parentElement?.dataset.mailIndex === '3000');
  assert.equal((await sample(page)).actual[1], 3001);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.parentElement.dataset.mailIndex), '2');
  await list.hover();
  await page.mouse.wheel(0, 800000);
  await page.waitForFunction(() => box.range()[1] === 3001);
  assert.equal((await sample(page)).actual[1], 3001);
  assert.equal(await page.evaluate(() => document.activeElement.parentElement.dataset.mailIndex), '2');
  await page.keyboard.press('ArrowDown');
  await sample(page);
  assert.equal(await page.evaluate(() => document.activeElement.parentElement.dataset.mailIndex), '3');
  const delta = await list.evaluate(el =>
    document.activeElement.getBoundingClientRect().top - el.getBoundingClientRect().top);
  assert(Math.abs(delta) <= 1);
}

async function pagedList(page, width) {
  await page.setViewportSize({ width, height: 800 });
  await page.evaluate(() => { window.box = mail.mount(120, { paged: true }); });
  const list = page.locator('.mail-list');
  await page.locator('.mail-row').first().waitFor();
  await sample(page);
  assert.deepEqual(await page.evaluate(() => box.pages), ['']);
  await list.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight * 1.75; });
  await page.locator('.mail-page-status').waitFor();
  assert(await list.evaluate(el => el.scrollHeight - el.scrollTop > el.clientHeight * 1.5));
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await settle(page);
  assert.equal(await page.evaluate(() => box.pages.length), 2);
  await page.evaluate(() => box.resolve());
  await page.waitForFunction(() => document.querySelectorAll('.mail-row').length === 60);
  await sample(page);
  assert.equal(await page.evaluate(() => box.pages.length), 2);
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForFunction(() => document.querySelectorAll('.mail-row').length === 90);
  assert.equal(await page.evaluate(() => box.pages.length), 3);
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForFunction(() => box.pages.length === 4 && document.querySelectorAll('.mail-row').length < 65);
  const result = await sample(page);
  assert(result.actual[0] >= 65 && result.actual[0] < 90);
}

async function tallList(page, width) {
  await page.setViewportSize({ width, height: 3200 });
  await page.evaluate(() => { window.box = mail.mount(90, { paged: true }); });
  await page.waitForFunction(() => box.pages.length === 2);
  await page.evaluate(() => box.resolve());
  await page.waitForFunction(() => document.querySelectorAll('.mail-row').length === 60);
  await settle(page);
  assert.equal(await page.evaluate(() => box.pages.length), 2);
}

test('mailbox bounds long lists, keeps anchors and starts one page ahead', async t => {
  const bundle = await fixture();
  const browser = await chromium.launch(testBrowserLaunchOptions());
  t.after(() => browser.close());
  const flows = [coldStart, longList, readerResize, historyRefresh, pagedList, tallList];
  for (const verify of flows) for (const width of [1280, 390]) {
    await t.test(`${verify.name} at ${width}px`, async subtest => {
      const page = await browser.newPage({ locale: 'zh-CN' });
      subtest.after(() => page.close());
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route(url, route => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(url);
      await page.addStyleTag({ content: bundle.css });
      await page.addScriptTag({ content: bundle.js });
      try { await verify(page, width); }
      finally { assert.deepEqual(errors, []); }
    });
  }
});
