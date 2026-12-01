import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { testBrowserArguments, testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const executable = process.argv[2];
if (!executable) throw new Error('Pass the compiled native test executable; start Vite on 1567.');
const output = new URL('../../../.codex-tmp/download-synchronization/', import.meta.url);
await mkdir(output, { recursive: true });
const native = spawn(executable, ['web_server::download_smoke::serves_shared_downloads', '--ignored', '--nocapture'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' ') },
});
let log = '';
native.stdout.on('data', bytes => { log += bytes; }); native.stderr.on('data', bytes => { log += bytes; });
const expect = baseExpect.configure({ timeout: 20_000 });
let nativeBrowser, browser;
const errors = [];
const recordErrors = page => page.on('pageerror', error => errors.push(error.message));
const screenshot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, output)), fullPage: true });
try {
  await expect.poll(async () => {
    try { return (await fetch('http://127.0.0.1:9377/json/version')).ok; } catch { return false; }
  }, { timeout: 60_000 }).toBe(true);
  nativeBrowser = await chromium.connectOverCDP('http://127.0.0.1:9377', { noDefaults: true });
  await expect.poll(() => nativeBrowser.contexts()[0].pages()
    .some(page => page.url().includes('download-sync-harness'))).toBe(true);
  const desktop = nativeBrowser.contexts()[0].pages().find(page => page.url().includes('download-sync-harness'));
  recordErrors(desktop);
  await desktop.waitForFunction(() => !!window.downloadSyncFixture);
  browser = await chromium.launch(testBrowserLaunchOptions({
    args: ['--host-resolver-rules=MAP remoteai-http.test 127.0.0.1'],
  }));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  await context.addInitScript(() => sessionStorage.setItem('codex-switch:hosted-web-api-key', 'download-sync-smoke-key'));
  const hosted = await context.newPage(); recordErrors(hosted);
  await hosted.goto('http://remoteai-http.test:1567/e2e/download-sync-harness.html?hosted');
  await hosted.waitForFunction(() => !!window.downloadSyncFixture);
  expect(await hosted.evaluate(() => isSecureContext)).toBe(false);
  const id = await hosted.evaluate(() => window.downloadSyncFixture.add('局域网下载.bin', true));
  await expect(desktop.getByRole('article', { name: '局域网下载.bin', exact: true })).toBeVisible();
  await expect.poll(() => desktop.evaluate(id => window.downloadSyncFixture.tasks()
    .find(task => task.id === id)?.status, id)).toBe('downloading');
  await expect.poll(() => desktop.evaluate(id => window.downloadSyncFixture.tasks()
    .find(task => task.id === id)?.received ?? 0, id)).toBeGreaterThan(0);
  await screenshot(desktop, 'windows-local-active'); await screenshot(hosted, 'lan-web-active');
  await desktop.evaluate(id => window.downloadSyncFixture.pause(id), id);
  for (const page of [hosted, desktop]) await expect.poll(() => page.evaluate(id => window.downloadSyncFixture.tasks()
    .find(task => task.id === id)?.status, id)).toBe('paused');
  await desktop.evaluate(id => window.downloadSyncFixture.resume(id), id);
  for (const page of [hosted, desktop]) await expect.poll(() => page.evaluate(id => window.downloadSyncFixture.tasks()
    .find(task => task.id === id)?.status, id)).toBe('ready');
  await hosted.evaluate(() => window.downloadSyncFixture.addKinds());
  await expect.poll(() => desktop.evaluate(() => window.downloadSyncFixture.tasks().length)).toBe(3);
  await expect(desktop.getByRole('article', { name: '会话同步.zip', exact: true })).toContainText('3');
  await screenshot(desktop, 'windows-local-completed'); await screenshot(hosted, 'lan-web-completed');
  const download = hosted.waitForEvent('download');
  await hosted.evaluate(id => window.downloadSyncFixture.save(id), id);
  const downloaded = await download;
  expect(downloaded.suggestedFilename()).toBe('局域网下载.bin');
  const bytes = await readFile(await downloaded.path());
  expect(bytes.length).toBe(1024 * 1024); expect(bytes.equals(Buffer.alloc(bytes.length, 65))).toBe(true);
  await hosted.reload(); await hosted.waitForFunction(() => !!window.downloadSyncFixture);
  await expect.poll(() => hosted.evaluate(() => window.downloadSyncFixture.tasks().length)).toBe(3);
  await hosted.evaluate(id => window.downloadSyncFixture.remove(id), id);
  await expect.poll(() => desktop.evaluate(() => window.downloadSyncFixture.tasks().length)).toBe(2);
  await screenshot(hosted, 'lan-web-deleted');
  await desktop.reload(); await desktop.waitForFunction(() => !!window.downloadSyncFixture);
  await expect.poll(() => desktop.evaluate(() => window.downloadSyncFixture.tasks().length)).toBe(2);
  const queued = await hosted.evaluate(() => window.downloadSyncFixture.queued());
  await expect.poll(() => desktop.evaluate(id => window.downloadSyncFixture.tasks()
    .find(task => task.id === id)?.status, queued)).toBe('queued');
  await desktop.evaluate(id => window.downloadSyncFixture.pause(id), queued);
  await expect.poll(() => hosted.evaluate(id => window.downloadSyncFixture.tasks()
    .find(task => task.id === id)?.status, queued)).toBe('paused');
  await desktop.evaluate(id => window.downloadSyncFixture.remove(id), queued);
  const legacy = await hosted.evaluate(() => window.downloadSyncFixture.seedLegacy());
  await hosted.reload(); await hosted.waitForFunction(() => !!window.downloadSyncFixture);
  await expect.poll(() => desktop.evaluate(id => window.downloadSyncFixture.tasks()
    .find(task => task.id === id)?.status, legacy)).toBe('ready');
  const legacyDownload = hosted.waitForEvent('download');
  await hosted.evaluate(id => window.downloadSyncFixture.save(id), legacy);
  expect(await readFile(await (await legacyDownload).path(), 'utf8')).toBe('legacy');
  await screenshot(hosted, 'lan-web-migrated');
  expect(errors).toEqual([]);
  await writeFile(new URL('results.json', output), JSON.stringify({
    nativeAndLan: 'passed', insecureHttp: 'passed', pauseResumeAcrossViews: 'passed',
    allRecordKinds: 'passed', reloadAndDeletion: 'passed', streamedFileBytes: bytes.length, errors,
    queuedTaskControl: 'passed', legacyRecordAndBytes: 'passed',
  }, null, 2));
  console.log('PASS native/LAN record, progress, pause/resume, save bytes, reload and deletion synchronization');
} finally {
  await writeFile(new URL('native.log', output), log);
  await browser?.close(); await nativeBrowser?.close(); native.kill();
}
