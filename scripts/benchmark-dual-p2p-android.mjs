import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { WebSocketServer } from 'ws';
import { ChatSessionsFixture } from '../shared/testing/chatSessions.mjs';
import { bundle } from './dual-p2p-bundle.mjs';
import { testBrowserLaunchOptions } from './test-browser.mjs';

const [serial, apk, output, version, runs = '3'] = process.argv.slice(2);
if (!serial || !/^[a-zA-Z0-9._:-]+$/.test(serial) || !apk || !output || !version || !/^[1-9]$/.test(runs)) {
  throw new Error('Usage: node scripts/benchmark-dual-p2p-android.mjs serial apk output current|shared-hash [runs]');
}

function coordinator() {
  const session = new ChatSessionsFixture();
  let policy;
  const server = createServer((request, response) => {
    if (request.url === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'local', role: 'user', email: 'fixture@example.test',
    }));
  });
  const sockets = new WebSocketServer({ server, path: '/device-chat' });
  sockets.on('connection', socket => {
    let joined = false;
    socket.on('message', bytes => {
      try {
        const frame = JSON.parse(bytes.toString());
        if (joined) { session.route(socket, frame); return; }
        joined = true;
        if (frame.role === 'desktop') policy = frame.policy;
        if (frame.role === 'mobile') socket.send(JSON.stringify({ type: 'chat-policy', policy }));
        session.join(socket, { role: frame.role, ownerId: 'local', deviceId: 'computer',
          expiresAt: Date.now() + 3600_000 }, frame);
      } catch (error) { console.error(error.message); socket.close(); }
    });
    socket.on('close', () => session.disconnect(socket));
  });
  return { server, close: () => {
    for (const client of sockets.clients) client.terminate();
    sockets.close(); server.closeAllConnections(); server.close();
  } };
}

async function host(page, port) {
  page.on('pageerror', error => console.error(error.message));
  page.on('console', event => { if (!event.text().startsWith('[remote-chat]')) console.info(event.text()); });
  await page.goto('http://127.0.0.1:' + port + '/');
  await page.addScriptTag({ content: await bundle(version, 'dual-p2p-android-host.ts') });
  const ready = page.waitForEvent('console', {
    predicate: event => event.text().startsWith('Android P2P fixture ready'),
  });
  await page.evaluate(url => window.exerciseP2p.start(url), 'ws://127.0.0.1:' + port + '/device-chat');
  return (await ready).text().split(' ').at(-1);
}

async function checkDownloads() {
  const report = JSON.parse(await readFile(output, 'utf8'));
  const expected = version === 'current' ? 2 : 1;
  let previous = [];
  for (const sample of report.samples) {
    const totals = sample.transport.map(peer =>
      peer.channels.find(channel => channel.label === 'remote-ai-file-v1')?.bytesReceived ?? 0);
    const deltas = totals.map((total, index) => total - (previous[index] ?? 0));
    if (deltas.length !== expected || deltas.some(count => count < sample.bytes / 10)) {
      throw new Error('Missing native file channel traffic ' + deltas.join(','));
    }
    console.info('File bytes received per peer', deltas);
    previous = totals;
  }
}

const exec = promisify(execFile);
const native = fileURLToPath(new URL('../apps/native', import.meta.url));
const adb = (...args) => exec('adb', ['-s', serial, ...args], { windowsHide: true, timeout: 30_000 });
const port = 15376;
const endpoint = 'tcp:' + port;
const script = 'scripts/benchmark-p2p-android.mjs';
const reverse = await adb('reverse', '--list');
if (reverse.stdout.includes('tcp:18786')) throw new Error('The Android benchmark control port is in use');
const test = coordinator();
const staging = await mkdtemp(path.join(tmpdir(), 'dual-p2p-'));
let browser, mapped = false;
try {
  await new Promise((resolve, reject) => {
    test.server.once('error', reject);
    test.server.listen(port, '127.0.0.1', resolve);
  });
  browser = await chromium.launch(testBrowserLaunchOptions({ headless: true,
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] }));
  const sha256 = await host(await browser.newPage(), port);
  const auth = path.join(staging, 'local.json');
  await writeFile(auth, JSON.stringify({ accessToken: 'fixture-only', email: 'fixture@example.test' }));
  await adb('reverse', '--no-rebind', endpoint, endpoint);
  mapped = true;
  const result = await exec(process.execPath, [script, '--serial', serial, '--apk', path.resolve(apk),
    '--auth-file', auth, '--runs', runs, '--server', 'http://127.0.0.1:' + port, '--device', 'computer',
    '--file', 'remoteai-dual-p2p-fixture.bin', '--sha256', sha256, '--output', path.resolve(output)],
  { cwd: native, windowsHide: true });
  console.info(result.stdout);
  await checkDownloads();
} finally {
  await browser?.close();
  test.close();
  if (mapped) await adb('reverse', '--remove', endpoint);
  await rm(staging, { recursive: true });
}
