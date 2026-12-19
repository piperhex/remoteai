import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { buildSync } from 'esbuild';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const file = name => new URL(name, import.meta.url);

export async function fixture({ width = 1370, height = 754, phone = false, source, desktop = false, initScript }) {
  const browser = await chromium.launch(testBrowserLaunchOptions());
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
  if (initScript) await page.addInitScript(initScript);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text().slice(0, 250));
  });
  const { workbookDocument, preferences } = await host;
  const settings = preferences('zh', phone, false, 1);
  const origin = 'http://tauri.localhost/';
  const url = origin + 'assets/workbooks/editor.js';
  const html = workbookDocument(randomUUID().replaceAll('-', ''), desktop ? { url } : { source });
  const body = '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<style>*{margin:0;border:0}iframe{width:100%;height:100vh}</style>'
    + '<iframe sandbox="allow-scripts"></iframe>';
  if (desktop) {
    const config = JSON.parse(fs.readFileSync(file('../../../apps/desktop/src-tauri/tauri.conf.json')));
    const csp = Object.entries(config.app.security.csp).map(([key, value]) => key + ' ' + value).join('; ');
    await page.route('**/*', route => {
      if (route.request().url() === origin) return route.fulfill({
        body, contentType: 'text/html', headers: { 'Content-Security-Policy': csp },
      });
      if (route.request().url() === url) return route.fulfill({ body: source, contentType: 'text/javascript' });
      errors.push('Unexpected request ' + route.request().url());
      return route.abort();
    });
    await page.goto(origin);
  } else await page.setContent(body);
  await page.evaluate(({ html, settings }) => {
    const frame = document.querySelector('iframe');
    window.messages = [];
    window.send = input => frame.contentWindow.postMessage(input, '*');
    window.addEventListener('message', ({ data, source }) => {
      if (source !== frame.contentWindow) return;
      window.messages.push(data);
      if (data.type === 'ready') {
        window.send({ type: 'settings', settings });
        window.send({ type: 'open', key: '1', name: '工作簿1.xlsx' });
      }
      if (data.type === 'snapshot') window.send({ ...data, type: 'saved', bytes: undefined });
    });
    frame.srcdoc = html;
  }, { html, settings });
  const frame = page.frameLocator('iframe');
  try {
    await frame.locator('.xg-view').waitFor({ timeout: 10000 });
    await page.waitForFunction(() => window.messages.some(event => event.type === 'snapshot'), null, { timeout: 5000 });
  } catch (error) {
    await browser.close();
    throw new Error(String(error) + '\n' + errors.join('\n'));
  }
  const language = async code => page.evaluate(settings => window.send({ type: 'settings', settings }),
    preferences(code, phone, false, 1));
  return { browser, page, frame, errors, language };
}

// Use the production message mapper and public catalogs, including the offline fallback policy.
// Ask Node for the public entry points. esbuild cannot traverse some Windows workspace junctions.
const languagePackage = createRequire(file('../../i18n/package.json'));
const entries = ['@remoteai/i18n', '@remoteai/i18n/client'];
const hostModule = buildSync({
  alias: Object.fromEntries(entries.map(name => [name, languagePackage.resolve(name)])),
  stdin: { contents: 'export * from "./document"; export * from "./editorMessages";',
    resolveDir: fileURLToPath(file('../../../shared/workbooks/')) },
  write: false, bundle: true, format: 'esm', minify: true,
});
const encoded = Buffer.from(hostModule.outputFiles[0].contents).toString('base64');
const host = import('data:text/javascript;base64,' + encoded);
