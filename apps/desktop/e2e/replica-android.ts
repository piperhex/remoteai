import { type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { WebSocketServer } from 'ws';
import { pair } from './attachment-android';
import { AttachmentBroker } from './lounge-attachments-support';
import type { Directory } from './replica-support';

type Library = 'notes' | 'boards' | 'workbooks';

function isolatedClipboard() {
  const noteCopies: string[] = [];
  return async (req: IncomingMessage) => {
    if (req.url === '/fixture/state?clipboard') return { noteCopies };
    if (req.url !== '/fixture/note-clipboard' || req.method !== 'POST') return;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    noteCopies.push(Buffer.concat(chunks).toString());
    return { copied: true };
  };
}

function api(kind: Library, cloud: Directory, page: Page) {
  let theme = 'light', offline = false;
  return async (req: IncomingMessage) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    if (url.pathname === '/fixture/state') {
      theme = url.searchParams.get('theme') || theme;
      if (!offline && url.searchParams.has('offline')) { offline = true; await page.close(); }
      if (url.searchParams.has('online')) offline = false;
      if (url.searchParams.has('seed')) { offline = false; cloud.seed(28, kind === 'boards' ? '设计草图 ' : undefined); }
      if (url.searchParams.has('folders') && cloud.tree?.folders.length === 1) {
        const parentId = cloud.tree.folders[0].id;
        const children = Array.from({ length: 24 }, (_, i) =>
          ({ title: '阅读计划 ' + (i + 1), id: randomUUID(), parentId }));
        cloud.putTree({ ...cloud.tree, folders: [...cloud.tree.folders, ...children] });
      }
      return { theme, offline, count: cloud.entries.size, tree: cloud.tree };
    }
    if (url.pathname.startsWith('/api/v1/' + kind)) {
      if (offline) return;
      if (req.method === 'GET') return cloud.list();
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const change = JSON.parse(Buffer.concat(chunks).toString());
      if (url.pathname === '/api/v1/' + kind + '/tree') return cloud.putTree(change);
      return cloud.put(url.pathname.split('/').pop()!, change);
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

interface AndroidReplicaOptions {
  kind: Library;
  page: Page;
  cloud: Directory;
  peers: AttachmentBroker;
  serial: string;
  fields: Record<string, string>;
  folders?: boolean;
}

export async function androidReplica(options: AndroidReplicaOptions, readBack?: () => Promise<void>) {
  const { kind, page, cloud, peers, serial, fields } = options;
  const prefix = kind.toUpperCase();
  const respond = api(kind, cloud, page);
  const clipboard = kind === 'notes' ? isolatedClipboard() : undefined;
  let readError: unknown;
  const server = createServer(async (req, res) => {
    if (req.url === '/fixture/state?readback' && readBack) {
      try { await readBack(); } catch (error) { readError = error; }
    }
    const data = await clipboard?.(req) ?? await respond(req);
    res.writeHead(data ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data ?? {}));
  });
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (socket, request) => pair(socket, request.url, peers));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = (server.address() as AddressInfo).port;
    const script = kind === 'workbooks' ? 'test-workbooks-sync-android'
      : options.folders ? 'test-note-tree-android' : 'test-' + kind + '-android';
    const output = kind === 'workbooks' && process.env.WORKBOOK_SCREENSHOTS
      || '../../.codex-tmp/' + kind + '/screenshots';
    const result = await promisify(execFile)(process.execPath, ['scripts/' + script + '.mjs'], {
      cwd: resolve('../native'), windowsHide: true, env: {
        ...process.env, ANDROID_SERIAL: serial, ...fields, [prefix + '_PORT']: String(port),
        [prefix + '_OUTPUT']: resolve(output),
      },
    });
    console.log(result.stdout);
    if (readError) throw readError;
  } finally {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}
