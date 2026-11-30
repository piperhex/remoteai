import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = path.join(root, '.codex-tmp/lan-parity/files-browser');
const entry = path.join(root, 'apps/desktop/src/api/browserFileTransfers.ts');
const i18nSource = path.join(root, 'packages/i18n/src');
const result = await build({ entryPoints: { module: entry,
  selections: path.join(root, 'apps/desktop/src/api/browserFileSelections.ts'),
  conversation: path.join(root, 'shared/conversation/fileApi.ts') }, outdir: 'output',
  bundle: true, write: false, format: 'esm', platform: 'browser',
  alias: { '@remoteai/i18n': path.join(i18nSource, 'index.ts'),
    '@remoteai/i18n/client': path.join(i18nSource, 'catalogs/client/index.ts'),
    '@remoteai/i18n/errors': path.join(i18nSource, 'errors.ts'),
    '@remoteai/i18n/error-templates': path.join(i18nSource, 'errorTemplates.json') },
});
const fixtureKey = randomBytes(24).toString('hex');
const transfers = [];
const tickets = new Map();
const bytes = Buffer.from('Remote AI file transfer fixture\n');
const largeSize = 80 * 1024 * 1024;
const chunk = Buffer.alloc(1024 * 1024, 65);
const lanIp = Object.values(networkInterfaces()).flat().find(address =>
  address?.family === 'IPv4' && !address.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address.address))?.address;
assert.ok(lanIp, 'A real LAN IPv4 address is required for this regression');
await mkdir(output, { recursive: true });

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function serve(request, response) {
  const script = result.outputFiles.find(file => '/' + path.basename(file.path) === request.url);
  if (script) {
    response.writeHead(200, { 'Content-Type': 'text/javascript' });
    response.end(script.contents); return;
  }
  if (request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<meta name="codex-switch-runtime" content="hosted"><title>File transport regression</title>');
    return;
  }
  const prefix = '/__codex_switch__/files/';
  if (!request.url.startsWith(prefix)) { response.writeHead(404); response.end(); return; }
  const route = request.url.slice(prefix.length);
  if (route.startsWith('download/')) {
    const token = route.split('/')[1];
    const ticket = tickets.get(token);
    if (!ticket || request.headers.cookie !== `rai_dl_${token}=${ticket.cookie}`) {
      json(response, 403, null); return;
    }
    tickets.delete(token);
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': ticket.large ? largeSize : bytes.length,
      'Content-Disposition': `attachment; filename="${ticket.filename}"`,
      'Set-Cookie': `rai_dl_${token}=; Path=${prefix}download/${token}/${ticket.filename}; Max-Age=0`,
    });
    if (!ticket.large) { response.end(bytes); return; }
    for (let index = 0; index < largeSize / chunk.length; index++) {
      if (!response.write(chunk)) await new Promise(resolve => response.once('drain', resolve));
    }
    response.end(); return;
  }
  if (request.headers['x-api-key'] !== fixtureKey) { json(response, 401, null); return; }
  if (route.startsWith('export/') || ['specialized/thread-export', 'specialized/conversation-file'].includes(route)) {
    const large = route.endsWith('diagnostics');
    const token = randomBytes(32).toString('hex');
    const cookie = randomBytes(32).toString('hex');
    const filename = large ? 'diagnostics.jsonl' : 'backup.cs';
    tickets.set(token, { cookie, filename, large });
    response.setHeader('Set-Cookie', `rai_dl_${token}=${cookie}; Path=${prefix}download/${token}/${filename}; HttpOnly; SameSite=Strict`);
    json(response, 200, { filename, downloadPath: `${prefix}download/${token}/${filename}`,
      result: { completedCount: 1, path: filename, message: 'fixture' } }); return;
  }
  let size = 0;
  const parts = [];
  for await (const part of request) { size += part.length; parts.push(part); }
  if (route.startsWith('specialized/')) {
    const body = Buffer.concat(parts);
    const length = body.readUInt32BE(0);
    const metadata = JSON.parse(body.subarray(4, 4 + length).toString());
    assert.equal(JSON.stringify(metadata).includes('browser-file:'), false);
    assert.deepEqual(body.subarray(4 + length), bytes);
    const value = route.endsWith('thread-preview') ? { items: [{ sessionId: 'fixture' }], readyCount: 1 }
      : route.endsWith('thread-import') ? { completedCount: 1, path: 'sessions.zip' } : { installed: true };
    json(response, 200, value); return;
  }
  transfers.push({ route, size, contentType: request.headers['content-type'], hasFilename: 'x-filename' in request.headers });
  const value = route.endsWith('/auth') ? 'fixture-account' : route.endsWith('/account-archive')
    ? { imported: 1, accountIds: ['fixture-account'], providersImported: 0, providerIds: [] }
    : { importedIds: ['fixture-account'], skipped: [] };
  json(response, 200, value);
}

const server = createServer((request, response) => {
  void serve(request, response).catch(error => { console.error(error); response.destroy(error); });
});
await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
const port = server.address().port;
let browser;
const evidence = [];
try {
  browser = await chromium.launch(testBrowserLaunchOptions());
  for (const host of ['127.0.0.1', lanIp]) {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.goto(`http://${host}:${port}`);
    await page.evaluate(key => sessionStorage.setItem('codex-switch:hosted-web-api-key', key), fixtureKey);
    const secure = await page.evaluate(() => isSecureContext);
    assert.equal(secure, host === '127.0.0.1');
    for (const kind of ['auth', 'account-json', 'compatible-json', 'sub2api-json', 'account-archive']) {
      const chooser = page.waitForEvent('filechooser');
      const upload = page.evaluate(async kind => {
        const api = await import('/module.js');
        const file = await api.chooseBrowserTransferFile(kind);
        return api.uploadBrowserFile(kind, file);
      }, kind);
      await (await chooser).setFiles({ name: kind === 'account-archive' ? 'fixture.cs' : 'fixture.json',
        mimeType: 'application/octet-stream', buffer: bytes });
      assert.ok(await upload);
    }
    for (const kind of ['account-archive', 'diagnostics']) {
      const downloadEvent = page.waitForEvent('download');
      const exported = await page.evaluate(async kind => (await import('/module.js')).downloadBrowserExport(kind), kind);
      const download = await downloadEvent;
      assert.equal(exported.status, 'exported');
      assert.equal(await download.failure(), null);
      const saved = await readFile(await download.path());
      assert.equal(saved.length, kind === 'diagnostics' ? largeSize : bytes.length);
      if (kind === 'account-archive') assert.deepEqual(saved, bytes);
    }
    for (const kind of ['thread-package', 'dream-skin']) {
      const chooser = page.waitForEvent('filechooser');
      const upload = page.evaluate(async kind => {
        const api = await import('/selections.js');
        if (kind === 'thread-package') {
          const handle = await api.chooseBrowserThreadPackage();
          await api.previewBrowserThreadImport(handle, 'fixture-home');
          return api.importBrowserThreads(handle, ['fixture'], 'fixture-home');
        }
        const selection = await api.chooseBrowserDreamSkinImage();
        return api.importBrowserDreamSkinImage(selection.path,
          { name: 'Fixture', appearance: 'auto', safeArea: 'auto', taskMode: 'auto' }, false);
      }, kind);
      await (await chooser).setFiles({ name: kind === 'thread-package' ? 'sessions.zip' : 'image.png',
        mimeType: 'application/octet-stream', buffer: bytes });
      assert.ok(await upload);
    }
    const threadDownloadEvent = page.waitForEvent('download');
    await page.evaluate(async () => (await import('/selections.js')).saveBrowserThreadPackage(['fixture'], 'fixture-home'));
    assert.equal(await (await threadDownloadEvent).failure(), null);
    const fileDownloadEvent = page.waitForEvent('download');
    await page.evaluate(async () => (await import('/conversation.js')).fileApi.perform(
      { path: 'explicit-conversation-file.txt', threadId: 'fixture' }, { type: 'saveAs' }));
    assert.equal(await (await fileDownloadEvent).failure(), null);
    evidence.push({ origin: `http://${host}:${port}`, secureContext: secure, imports: 5,
      specialized: ['thread-preview', 'thread-import', 'dream-skin', 'thread-export', 'conversation-file'],
      downloads: ['backup.cs', 'diagnostics.jsonl', 'sessions.zip', 'conversation-file'], largestDownloadBytes: largeSize,
      note: 'Real browser picker, binary HTTP upload and native download; backend uses deterministic fixtures.' });
    await context.close();
  }
  assert.equal(transfers.length, 10);
  assert.ok(transfers.every(transfer => transfer.size === bytes.length && !transfer.hasFilename));
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ evidence, transfers }, null, 2) + '\n');
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
