import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from './test-browser.mjs';

test('mail cache persists by identity, merges tab writes and retires old sessions', async () => {
  const entry = fileURLToPath(new URL('../shared/mailbox/browserCache.ts', import.meta.url));
  const buildResult = await build({ configFile: false, logLevel: 'silent', build: {
    lib: { entry, name: 'mail', formats: ['iife'] }, write: false,
  } });
  const source = buildResult[0].output[0].code;
  const browser = await chromium.launch(testBrowserLaunchOptions());
  try {
    const context = await browser.newContext();
    await context.route('http://localhost/mail-cache-test', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Mailbox cache</title>',
    }));
    const tabs = await Promise.all([context.newPage(), context.newPage()]);
    const install = async page => {
      await page.addScriptTag({ content: source });
      await page.evaluate(() => {
        window.scope = mail.mailboxCacheScope('https://one.test', 'account');
        window.cache = mail.browserMailboxCache(scope);
      });
    };
    for (const page of tabs) {
      await page.goto('http://localhost/mail-cache-test');
      await install(page);
    }
    const [a, b] = tabs;
    await Promise.all(tabs.map((page, i) => page.evaluate(index => cache.update(raw =>
      JSON.stringify([...(JSON.parse(raw || '[]')), index])), i)));
    assert.deepEqual(await a.evaluate(async () => JSON.parse(await cache.read()).sort()), [0, 1]);
    await a.evaluate(async () => {
      await cache.writeDetail('["qq","INBOX","1.1"]', 'first message');
      await cache.writeDetail('["outlook","INBOX","1.1"]', 'second message');
    });
    await a.reload();
    await install(a);
    assert.equal(await a.evaluate(() => cache.readDetail('["qq","INBOX","1.1"]')), 'first message');
    const isolated = await a.evaluate(async () => Promise.all([['https://two.test', 'account'],
      ['https://one.test', 'another']].map(([url, user]) =>
      mail.browserMailboxCache(mail.mailboxCacheScope(url, user)).readDetail('["qq","INBOX","1.1"]'))));
    assert.deepEqual(isolated, [null, null]);
    await b.evaluate(() => cache.clearDetails('["qq",'));
    assert.deepEqual(await a.evaluate(() => Promise.all([
      cache.readDetail('["qq","INBOX","1.1"]'), cache.readDetail('["outlook","INBOX","1.1"]'),
    ])), [null, 'second message']);
    await a.evaluate(() => mail.clearBrowserMailboxCache(scope));
    await b.evaluate(() => cache.write('late response'));
    assert.equal(await a.evaluate(() => mail.browserMailboxCache(scope).read()), null);
    assert.equal(await b.evaluate(() => cache.readDetail('["outlook","INBOX","1.1"]')), null);
  } finally { await browser.close(); }
});
