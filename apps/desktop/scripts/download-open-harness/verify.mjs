import { spawn } from 'node:child_process';
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { testBrowserArguments } from '../../../../scripts/test-browser.mjs';

const executable = process.argv[2];
if (!executable) throw new Error('Pass the native test executable; start desktop Vite on 1554.');
const output = new URL('../../../../.codex-tmp/download-open-performance/', import.meta.url);
await mkdir(output, { recursive: true });
const expect = baseExpect.configure({ timeout: 60_000 });
let log = '', native, browser;
const results = [], saved = [];

async function start() {
  native = spawn(executable, ['download_files::smoke::download_open_fixture', '--ignored', '--nocapture'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' ') },
  });
  native.stdout.on('data', chunk => { log += chunk; }); native.stderr.on('data', chunk => { log += chunk; });
  await expect.poll(async () => {
    try { return (await fetch('http://127.0.0.1:9374/json/version')).ok; } catch { return false; }
  }).toBe(true);
  browser = await chromium.connectOverCDP('http://127.0.0.1:9374', { noDefaults: true });
  const page = browser.contexts()[0].pages()[0];
  page.on('pageerror', error => { log += '\n' + error.stack; });
  await page.waitForFunction(() => !!window.downloadOpenFixture);
  return page;
}
async function stop() {
  await browser?.close(); browser = undefined;
  if (native && native.exitCode === null) {
    const exited = new Promise(resolve => native.once('exit', resolve)); native.kill(); await exited;
  }
  await expect.poll(async () => {
    try { await fetch('http://127.0.0.1:9374/json/version'); return false; } catch { return true; }
  }).toBe(true);
}
async function reveal(page, context) {
  const calls = [];
  const record = request => {
    if (/^(http:\/\/ipc.localhost|ipc:\/\/localhost)\//.test(request.url())) calls.push(request.url());
  };
  page.on('request', record);
  const timing = await page.evaluate(() => window.downloadOpenFixture.measure('reveal'));
  page.off('request', record);
  const result = { ...context, ...timing, calls: calls.length, writes: calls.filter(value => /write/.test(value)).length };
  results.push(result); console.log(JSON.stringify(result));
  expect(result.writes).toBe(0); expect(result.calls).toBe(1);
}

try {
  let page = await start();
  for (const mode of ['local', 'remote']) {
    const seeded = await page.evaluate(mode => window.downloadOpenFixture.seed(mode, mode === 'local' ? 192 : 8), mode);
    saved.push({ mode, ...seeded });
    expect((await stat(seeded.path)).size).toBe((mode === 'local' ? 192 : 8) * 1024 * 1024);
    await reveal(page, { mode, state: 'first-open', downloadMs: seeded.downloadMs });
    await reveal(page, { mode, state: 'repeat-open' });
    await page.screenshot({ path: fileURLToPath(new URL('windows-' + mode + '-ready.png', output)) });
  }
  const migrated = await page.evaluate(() => window.downloadOpenFixture.migrate());
  expect(migrated.remaining).toBe(0); expect(migrated.status).toBe('ready');
  results.push({ migration: migrated });
  await stop();
  page = await start();
  for (const item of saved) {
    const restored = await page.evaluate(id => window.downloadOpenFixture.restore(id), item.id);
    expect(restored.status).toBe('ready'); expect(restored.path).toBe(item.path);
    await reveal(page, { mode: item.mode, state: 'after-process-restart' });
  }
} finally {
  await writeFile(new URL('results.json', output), JSON.stringify(results, null, 2));
  await writeFile(new URL('native.log', output), log);
  await stop();
}
