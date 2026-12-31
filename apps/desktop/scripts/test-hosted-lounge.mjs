import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { hostedEventsFixture } from './hosted-ws-fixture.mjs';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const evidence = resolve(appRoot, '../../.codex-tmp/lan-parity/lounge-evidence');
await mkdir(evidence, { recursive: true });
const port = 1510, origin = `http://lan-lounge.test:${port}`;
const server = await createServer({ root: appRoot, configFile: resolve(appRoot, 'scripts/vite.config.ts'),
  cacheDir: resolve(appRoot, '../../.codex-tmp/lan-parity/lounge-vite'),
  server: { host: '127.0.0.1', port, hmr: false, strictPort: true, allowedHosts: ['lan-lounge.test'],
    headers: { 'Content-Security-Policy': `connect-src 'self' ws://lan-lounge.test:${port}; img-src 'self' data: blob:; media-src 'self' blob:` } },
});
await server.listen();
const browser = await chromium.launch(testBrowserLaunchOptions({ headless: true,
  args: ['--host-resolver-rules=MAP lan-lounge.test 127.0.0.1'] }));
const evidenceRuns = [];
try {
  for (const dark of [false, true]) {
    const context = await browser.newContext({ viewport: { width: dark ? 800 : 1280, height: 800 } });
    const page = await context.newPage();
    const external = [], errors = [], requests = [], streams = new Map();
    const events = hostedEventsFixture({ key: 'hosted-lounge-fixture-key', streams, onError: error => errors.push(String(error)) });
    const stop = events.attach(server.httpServer);
    page.on('pageerror', error => errors.push(String(error)));
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin) external.push(request.url());
    });
    page.on('websocket', socket => {
      if (new URL(socket.url()).host !== new URL(origin).host) external.push(socket.url());
    });
    await page.route('**/__codex_switch__/api/invoke', async route => {
      const body = route.request().postDataJSON();
      requests.push(body.command);
      const result = body.command === 'cloud_lounge_ticket' ? { ticket: 'fixture-ticket' }
        : body.command === 'get_cloud_auth_state' ? { authenticated: true } : null;
      await route.fulfill({ json: { ok: true, result } });
    });
    const push = (stream, value) => {
      const data = Buffer.from(JSON.stringify(value));
      for (let offset = 0; offset < data.length; offset += 256 * 1024) {
        stream.events.push({ sequence: ++stream.sequence, channel: 'lounge', payload: { type: 'chunk', offset,
          total: data.length, data: data.subarray(offset, offset + 256 * 1024).toString('base64') } });
      }
      events.flush();
    };
    await page.route('**/__codex_switch__/streams', async route => {
      const body = route.request().postDataJSON(); requests.push(body);
      assert.equal(route.request().headers()['x-api-key'], 'hosted-lounge-fixture-key');
      let result = null;
      if (body.action === 'open') {
        assert.equal(body.command, 'hosted_lounge_open');
        assert.deepEqual(body.args.identity, { baseUrl: 'https://lounge.fixture.invalid', userId: 'alice' });
        assert.equal(body.args.url, undefined);
        const id = String(streams.size + 1);
        streams.set(id, { endpoint: body.args.endpoint, token: `token-${id}`, sequence: 1, bytes: [], events: [
          { sequence: 1, channel: 'lounge', payload: { type: 'ready' } }], auth: undefined });
        result = { id, token: `token-${id}`, result: null };
      } else {
        assert.ok(body.action === 'invoke' || body.action === 'close', 'unexpected stream read over HTTP');
        const stream = streams.get(body.id); assert.ok(stream);
        assert.equal(body.token, `token-${body.id}`);
        if (body.action === 'invoke') {
          assert.equal(body.command, 'hosted_lounge_send');
          const bytes = Buffer.from(body.args.data, 'base64');
          assert.equal(body.args.offset, stream.bytes.reduce((sum, value) => sum + value.length, 0));
          stream.bytes.push(bytes);
          if (body.args.offset + bytes.length === body.args.total) {
            const frame = JSON.parse(Buffer.concat(stream.bytes)); stream.bytes = [];
            if (frame.type === 'authenticate') {
              stream.auth = frame;
              if (stream.endpoint === 'messages') {
                push(stream, { type: 'ready', user: { id: 'alice', account: 'alice@example.test' },
                  direct: true, receipts: true, attachments: true, deviceSync: true });
                push(stream, { type: 'message', id: 'welcome', sender: { id: 'bob', account: 'bob@example.test' },
                  text: 'HOSTED_LOUNGE_RECEIVED', images: [], sentAt: new Date().toISOString() });
              } else push(stream, { type: 'sync-registered' });
            } else if (frame.type === 'message') {
              push(stream, { ...frame, sender: { id: 'alice', account: 'alice@example.test' },
                sentAt: new Date().toISOString() });
            }
          }
        }
      }
      await route.fulfill({ json: { ok: true, result } });
    });
    await page.goto(`${origin}/e2e/hosted-lounge-harness.html${dark ? '?dark=1' : ''}`);
    assert.equal(await page.evaluate(() => isSecureContext), false);
    await page.getByText('HOSTED_LOUNGE_RECEIVED', { exact: true }).waitFor();
    const input = page.locator('.lounge-composer textarea');
    await input.fill('HOSTED_LOUNGE_SENT');
    await input.press('Enter');
    await page.waitForFunction(() => document.querySelector('.lounge-composer textarea')?.value === '');
    await page.getByText('HOSTED_LOUNGE_SENT', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('.lounge-page') !== null);
    const deadline = Date.now() + 10_000;
    while ((streams.size < 3 || [...streams.values()].some(stream => !stream.auth)) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(streams.size, 3, 'message, history sync and attachment sockets all use the host');
    const transfers = [...streams.values()].filter(stream => stream.endpoint === 'transfers');
    assert.equal(transfers.length, 2);
    assert.ok(transfers.some(stream => stream.auth?.purpose === 'attachments'));
    assert.ok(transfers.some(stream => stream.auth?.role === 'lounge' && !stream.auth?.purpose));
    assert.equal(events.stats.streams, 1, 'all hosted streams share one WebSocket');
    assert.ok(events.stats.acknowledgements > 0);
    assert.equal(events.stats.rejected, 0);
    assert.deepEqual(external, []); assert.deepEqual(errors, []);
    await page.screenshot({ path: resolve(evidence, dark ? 'hosted-lounge-dark-narrow.png' : 'hosted-lounge-light.png') });
    evidenceRuns.push({ dark, streams: streams.size, external, errors, requestCount: requests.length, push: events.stats });
    await context.close();
    stop();
  }
  await writeFile(resolve(evidence, 'verification.json'), JSON.stringify(evidenceRuns, null, 2));
  console.log(JSON.stringify(evidenceRuns));
} finally { await browser.close(); await server.close(); }
