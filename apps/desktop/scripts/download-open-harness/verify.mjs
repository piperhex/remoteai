import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { testBrowserArguments } from '../../../../scripts/test-browser.mjs';

const executable = process.argv[2];
if (!executable) throw new Error('Pass the native test executable; start desktop Vite on 1554.');
const output = new URL('../../../../.codex-tmp/download-open-performance/', import.meta.url);
await mkdir(output, { recursive: true });
const native = spawn(executable, ['download_files::smoke::download_open_fixture', '--ignored', '--nocapture'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' ') },
});
let log = '';
native.stdout.on('data', chunk => { log += chunk; });
native.stderr.on('data', chunk => { log += chunk; });
const expect = baseExpect.configure({ timeout: 30_000 });
let browser;
const results = [];
try {
  await expect.poll(async () => {
    try { return (await fetch('http://127.0.0.1:9374/json/version')).ok; } catch { return false; }
  }).toBe(true);
  browser = await chromium.connectOverCDP('http://127.0.0.1:9374', { noDefaults: true });
  const page = browser.contexts()[0].pages()[0];
  const calls = [];
  page.on('request', request => {
    if (/^(http:\/\/ipc.localhost|ipc:\/\/localhost)\//.test(request.url())) calls.push(request.url());
  });
  page.on('pageerror', error => { log += `\n${error.stack}`; });
  await page.waitForFunction(() => !!window.downloadOpenFixture);
  for (const mode of ['local', 'remote']) {
    await page.evaluate(mode => window.downloadOpenFixture.seed(mode, mode === 'local' ? 192 : 8), mode);
    await page.getByRole('article').waitFor();
    for (const action of mode === 'local' ? ['legacy', 'reveal', 'reveal'] : ['reveal', 'reveal']) {
      calls.length = 0;
      const result = await page.evaluate(action => window.downloadOpenFixture.measure(action), action);
      results.push({ mode, ...result, calls: calls.length, writes: calls.filter(value => /write/.test(value)).length });
      console.log(JSON.stringify(results.at(-1)));
    }
    expect(results.at(-1).writes).toBe(0);
    expect(results.at(-1).calls).toBe(1);
    await page.screenshot({ path: fileURLToPath(new URL(`windows-${mode}-ready.png`, output)) });
  }
  expect(results[0].writes).toBe(768);
  expect(results[1].writes).toBe(48);
} finally {
  await writeFile(new URL('results.json', output), JSON.stringify(results, null, 2));
  await writeFile(new URL('native.log', output), log);
  await browser?.close();
  native.kill();
}
