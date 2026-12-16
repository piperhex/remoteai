import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { WebSocketServer } from 'ws';
import { pair } from './attachment-android';
import { AttachmentBroker } from './lounge-attachments-support';
import { create, Directory, name, plan, startNotes, visit } from './notes-support';

const serial = process.env.NOTES_ANDROID_SERIAL;

function api(cloud: Directory, page: Page) {
  let theme = 'light', offline = false;
  return async (req: IncomingMessage) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    if (url.pathname === '/fixture/state') {
      theme = url.searchParams.get('theme') || theme;
      if (!offline && url.searchParams.has('offline')) { offline = true; await page.close(); }
      if (url.searchParams.has('seed')) { offline = false; cloud.seed(28); }
      return { theme, offline, count: cloud.entries.size };
    }
    if (url.pathname.startsWith('/api/v1/notes')) {
      if (offline) return;
      if (req.method === 'GET') return cloud.list();
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      return cloud.put(url.pathname.split('/').pop()!, JSON.parse(Buffer.concat(chunks).toString()));
    }
    switch (url.pathname) {
      case '/fixture/config': return { theme };
      case '/auth/me': return { id: 'discovery', email: 'discovery@example.test', role: 'user' };
      case '/devices': case '/devices/providers': return { devices: [] };
      case '/lounge/ticket': return { ticket: 'fixture' };
      case '/sync/accounts/summary': return { accounts: [] };
      default: return {};
    }
  };
}

// Opt in with a physical device and the isolated -PnotesTest application.
if (serial) test('Android reads a browser replica, edits offline and restores it after restart', async ({ page }) => {
  test.setTimeout(480_000);
  const cloud = new Directory();
  const peers = new AttachmentBroker();
  await startNotes(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page, name, plan);
  const respond = api(cloud, page);
  const server = createServer(async (req, res) => {
    const data = await respond(req);
    res.writeHead(data ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data ?? {}));
  });
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (socket, request) => pair(socket, request.url, peers));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = (server.address() as AddressInfo).port;
    const result = await promisify(execFile)(process.execPath, ['scripts/test-notes-android.mjs'], {
      cwd: resolve('../native'), windowsHide: true, env: {
        ...process.env, ANDROID_SERIAL: serial, NOTES_PORT: String(port), NOTES_MARKER: plan, NOTES_TITLE: name,
        NOTES_OUTPUT: resolve('../../.codex-tmp/notes/screenshots'),
      },
    });
    console.log(result.stdout);
    expect(peers.recoveryRequests).toBe(1);
    expect(peers.relayFrames).toBeGreaterThan(0);
    expect(JSON.stringify(cloud.puts)).not.toMatch(/南门|Weekend/);
  } finally {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
});
