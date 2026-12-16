import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { capture, create, draw, elements, start, visit } from './boards-support';
import { Directory } from './replica-support';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { boardDocument } = require('../../../shared/boards/markup') as typeof import('../../../shared/boards/markup');
const { emptyScene } = require('../../../shared/boards/scene') as typeof import('../../../shared/boards/scene');

function desktopPolicy() {
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  return Object.entries(config.app.security.csp).map(([key, value]) => key + ' ' + value).join('; ');
}

// Run after build:desktop and build:web to exercise the emitted, hashed editor assets.
if (process.env.BOARDS_PRODUCTION) for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' loads the bundled Excalidraw under the packaged policy', async ({ page }) => {
    const desktop = mode !== 'web';
    const root = resolve(desktop ? 'dist' : '../web/dist');
    const base = desktop ? 'http://127.0.0.1:15482/' : 'http://127.0.0.1:15483/web/';
    const assets: string[] = [], errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', event => {
      if (event.type() !== 'error') return;
      if (/content security policy|unsafe-eval|Failed to load language/i.test(event.text())) {
        errors.push(event.text().slice(0, 200));
      }
    });
    await start(page, { mode, cloud: new Directory() });
    await page.route(base + '**', async route => {
      const file = route.request().url().slice(base.length).split('?')[0] || 'index.html';
      const path = resolve(root, file);
      if (!path.startsWith(root + sep) || !existsSync(path)) return route.abort();
      if (file.startsWith('assets/boards/')) assets.push(file);
      const headers = desktop && file === 'index.html' ? { 'Content-Security-Policy': desktopPolicy() } : undefined;
      await route.fulfill({ path, headers });
    });
    await visit(page, mode);
    expect(assets).toHaveLength(0);
    await create(page);
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatch(/^assets\/boards\/editor-[0-9a-f]{16}\.js$/);
    await draw(page);
    await expect.poll(() => elements(page)).toEqual(['rectangle']);
    await expect(page.locator('.boards-status')).toContainText('本机副本');
    await capture(page, mode + '-light-production');
    expect(errors).toEqual([]);
  });
}

if (process.env.BOARDS_PRODUCTION) test('Native standalone document runs from about:blank', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => { errors.push(error.message); console.log(error.message.slice(0, 200)); });
  page.on('console', msg => { if (msg.type() === 'error') console.log(msg.text().slice(0, 200)); });
  const script = readFileSync('../native/vendor/packages/excalidraw/editor.txt', 'utf8');
  await page.evaluate((settings) => {
    Object.assign(window, { ReactNativeWebView: { postMessage(raw: string) {
      const data = JSON.parse(raw);
      if (data.type === 'ready') Reflect.get(window, 'receiveBoard')(settings);
      if (data.type === 'loaded') document.body.dataset.loaded = 'yes';
    } } });
  }, { locale: 'zh-CN', dark: false, accent: '#078762', muted: '#718078', label: 'test', scene: emptyScene });
  await page.setContent(boardDocument());
  await page.evaluate(script);
  await expect(page.locator('body')).toHaveAttribute('data-loaded', 'yes', { timeout: 15_000 });
  await expect(page.locator('canvas.interactive')).toBeVisible();
  await expect(page.getByTestId('toolbar-rectangle')).toHaveAttribute('aria-label', /矩形/);
  expect(errors).toEqual([]);
});
