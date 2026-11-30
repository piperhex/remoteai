import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testBrowserLaunchOptions } from '../../../../scripts/test-browser.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const report = path.resolve(root, '../../.codex-tmp/lan-parity/remote-evidence');
await mkdir(report, { recursive: true });
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30',
  '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
  '-x264-params', 'aud=1:keyint=30:repeat-headers=1:scenecut=0', '-f', 'h264', path.join(report, 'fixture.h264')]);
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-t', '2', '-ac', '2', '-c:a', 'libopus', path.join(report, 'fixture.ogg')]);
const fixturePlugin = { name: 'hosted-remote-fixture', configureServer(server) {
server.middlewares.use(async (request, response, next) => {
  // Vite injects an inline React-refresh preamble; production does not need that script exception.
  response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; "
    + "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; "
    + "img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; worker-src 'self' blob:");
  if (!['/fixture.h264', '/fixture.ogg'].includes(request.url)) { next(); return; }
  response.setHeader('Content-Type', 'application/octet-stream');
  response.end(await readFile(path.join(report, request.url.slice(1))));
});
} };
const server = await createServer({ root, configFile: path.join(root, 'scripts/vite.config.ts'), plugins: [fixturePlugin],
  server: { port: 1499, host: '127.0.0.1', strictPort: true, allowedHosts: ['remoteai-http.test'],
    watch: null, hmr: false } });
await server.listen();
const browser = await chromium.launch(testBrowserLaunchOptions({ headless: true,
  args: ['--host-resolver-rules=MAP remoteai-http.test 127.0.0.1', '--no-proxy-server',
    '--autoplay-policy=no-user-gesture-required'] }));
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [], requests = [];
page.on('pageerror', error => errors.push(String(error)));
page.on('request', request => requests.push(request.url()));
try {
  await page.goto('http://remoteai-http.test:1499/scripts/testing/fixtures/hosted-remote.html');
  await page.waitForFunction(() => typeof window.startRemoteMediaCheck === 'function');
  const stats = await page.evaluate(async () => {
    window.remoteMediaEvidence = await window.startRemoteMediaCheck(); return window.remoteMediaEvidence.stats;
  });
  if (stats.secure || stats.webCodecs || stats.framesDecoded < 20 || stats.frameWidth !== 640
    || stats.frameHeight !== 360 || stats.audioTracks < 1 || stats.audioPeak < 0.001) {
    throw new Error(`HTTP media validation failed: ${JSON.stringify(stats)}`);
  }
  await page.screenshot({ path: path.join(report, 'hosted-http-remote-desktop-media.png'), fullPage: true });
  await page.getByRole('button', { name: /端口映射|Port Mapping/i }).first().click();
  await page.locator('#media-evidence').evaluate(element => { element.style.display = 'none'; });
  await page.screenshot({ path: path.join(report, 'hosted-http-port-mappings.png'), fullPage: true });
  await page.getByRole('button', { name: /新建映射|New Mapping/i }).first().click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).waitFor();
  await page.waitForTimeout(500);
  await page.getByRole('dialog').evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  await page.screenshot({ path: path.join(report, 'hosted-http-port-mapping-editor.png'), fullPage: true });
  const cleanup = await page.evaluate(() => window.remoteMediaEvidence.close());
  if (cleanup.length < 2 || cleanup.some(state => state !== 'ended')) throw new Error('Media tracks leaked');
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto('http://remoteai-http.test:1499/scripts/testing/fixtures/hosted-remote.html?font=20&theme=dark');
  await page.getByRole('button', { name: /Switch computer/i }).click();
  await page.getByRole('menuitemradio', { name: /Remote test computer/ }).waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(report, 'hosted-http-device-picker-dark-20px.png'), fullPage: true });
  await page.getByRole('menuitemradio', { name: /Remote test computer/ }).click();
  await page.getByRole('button', { name: /Port Mapping/i }).first().click();
  await page.locator('#media-evidence').evaluate(element => { element.style.display = 'none'; });
  await page.getByRole('button', { name: /New Mapping/i }).first().click();
  await page.getByRole('dialog').waitFor();
  await page.waitForTimeout(500);
  await page.getByRole('dialog').evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  await page.screenshot({ path: path.join(report, 'hosted-http-mapping-editor-dark-20px.png'), fullPage: true });
  await page.goto('http://remoteai-http.test:1499/scripts/testing/fixtures/hosted-remote.html?lang=zh');
  await page.getByRole('button', { name: '端口映射', exact: true }).click();
  await page.locator('#media-evidence').evaluate(element => { element.style.display = 'none'; });
  await page.getByRole('button', { name: '新建映射', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  await page.waitForTimeout(500);
  const domain = page.getByRole('dialog').getByPlaceholder('app.localhost');
  if (!await domain.isDisabled()) throw new Error('Hosted custom-domain field must be disabled');
  await page.getByText('自定义域名需在客户端中设置；此页面仅管理端口映射。').waitFor();
  await page.screenshot({ path: path.join(report, 'hosted-http-mapping-editor-zh.png'), fullPage: true });
  const outside = requests.filter(url => /^https?:/.test(url) && !url.startsWith('http://remoteai-http.test:1499/'));
  await writeFile(path.join(report, 'verification.json'), JSON.stringify({ stats, cleanup, errors, outside }, null, 2));
  if (errors.length || outside.length) throw new Error(JSON.stringify({ errors, outside }));
  console.log(JSON.stringify({ report, stats }));
} finally { await browser.close(); await server.close(); }
