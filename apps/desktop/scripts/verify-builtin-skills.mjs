import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

// Run against a local host without sending a message or changing any plugin settings.
const origin = new URL(process.argv[2]);
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname), 'Use a local test host.');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = path.join(root, '.codex-tmp/builtin-skills');
await mkdir(output, { recursive: true });
const dist = path.join(root, 'apps/desktop/dist');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };
const preview = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname.startsWith('/__codex_switch__/')) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const upstream = await fetch(url, { method: request.method,
        headers: { 'Content-Type': 'application/json', Origin: origin.origin },
        ...(request.method !== 'GET' ? { body: Buffer.concat(chunks) } : {}) });
      response.writeHead(upstream.status, {
        'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
      });
      response.end(Buffer.from(await upstream.arrayBuffer()));
      return;
    }
    const filename = path.resolve(dist, '.' + url.pathname, url.pathname.endsWith('/') ? 'index.html' : '');
    if (!filename.startsWith(dist + path.sep)) { response.writeHead(403); response.end(); return; }
    let bytes = await readFile(filename);
    if (path.extname(filename) === '.html') {
      bytes = Buffer.from(bytes.toString().replace('<head>',
        '<head><meta name="codex-switch-runtime" content="hosted">'));
    }
    response.setHeader('Content-Type', mime[path.extname(filename)] ?? 'application/octet-stream');
    response.end(bytes);
  } catch {
    response.writeHead(502); response.end();
  }
});
await new Promise(resolve => preview.listen(0, '127.0.0.1', resolve));
const previewOrigin = `http://127.0.0.1:${preview.address().port}`;
const resources = [
  'chrome-extension/SKILL.md',
  'remoteai-computer-use/skills/computer-use/SKILL.md',
  'remoteai-remote-command/skills/remote-command/SKILL.md',
];
const names = await Promise.all(resources.map(async resource => {
  const contents = await readFile(path.join(root, 'apps/desktop/src-tauri/resources', resource), 'utf8');
  return /^name: (.+)$/m.exec(contents)[1].trim();
}));
let browser;
try {
  browser = await chromium.launch(testBrowserLaunchOptions());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await page.goto(`${previewOrigin}/?page=codexGui`);
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  await input.waitFor();
  const suggest = async text => { await input.fill(text); await input.press('End'); };
  for (const name of names) {
    await suggest(`/${name}`);
    await page.getByRole('option').filter({ has: page.getByText(name, { exact: true }) }).click();
    const chip = input.locator('[data-skill]');
    const selected = JSON.parse(await chip.getAttribute('data-skill'));
    assert.equal(selected.name, name);
    assert.ok(selected.path.replaceAll('\\', '/').endsWith(`/${name}/SKILL.md`));
  }
  await suggest('/remoteai');
  for (const name of names) {
    await page.getByRole('option').filter({ has: page.getByText(name, { exact: true }) }).waitFor();
  }
  await page.screenshot({ path: path.join(output, 'lan-web-light-menu.png') });
  await page.setViewportSize({ width: 900, height: 800 });
  await page.screenshot({ path: path.join(output, 'lan-web-light-menu-narrow.png') });
  await input.fill('');
  console.log(`Verified LAN Web skill suggestions and selection: ${names.join(', ')}`);
} finally {
  await browser?.close();
  preview.closeAllConnections();
  await new Promise(resolve => preview.close(resolve));
}
