import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { WebSocketServer, type WebSocket } from 'ws';
import { AttachmentBroker } from './lounge-attachments-support';
import { imageHash, sendPhoto } from './mind-map-images';
import { captures, type cloudStorage } from './mind-map-support';
import type { MapUpdate } from '../../../shared/mind-map/model';

const serial = process.env.MIND_MAP_ANDROID_SERIAL;

function screenshotUrl(name: string) {
  return 'data:image/png;base64,' + readFileSync(resolve(captures, name + '.png')).toString('base64');
}

// Android accessibility can report the old WebView bounds after a CSS translation. Check the rendered root.
async function rootPixels(page: Page, name: string) {
  return page.evaluate(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.round(image.width * .52);
    const height = canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    let x = 0, y = 0, count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - 38) + Math.abs(data[i + 1] - 67) + Math.abs(data[i + 2] - 221) > 12) continue;
      x += i / 4 % width;
      y += Math.floor(i / 4 / width);
      count++;
    }
    return { x: x / count, y: y / count };
  }, screenshotUrl(name));
}

async function checkPhotoMotion(page: Page, label: string) {
  const shots = ['', '-out', '-pan'].map(suffix => screenshotUrl(label + '-preview' + suffix));
  const changes = await page.evaluate(async sources => {
    const images = await Promise.all(sources.map(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;
    }));
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 160;
    const ctx = canvas.getContext('2d')!;
    const frames = images.map(image => {
      // Compare only the middle of the picture, away from the status bar and controls.
      ctx.drawImage(image, 0, image.height / 3, image.width, image.height / 3, 0, 0, canvas.width, canvas.height);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    });
    return frames.slice(1).map((next, index) =>
      next.filter((v, i) => Math.abs(v - frames[index][i]) > 36).length);
  }, shots);
  for (const count of changes) expect(count).toBeGreaterThan(1000);
}

function pair(socket: WebSocket, path: string | undefined, broker: AttachmentBroker) {
  if (path === '/lounge/socket') {
    socket.on('message', data => {
      const { type } = JSON.parse(data.toString());
      if (type === 'authenticate') socket.send(JSON.stringify({
        type: 'ready', user: { id: 'discovery', account: 'discovery@example.test' }, attachments: true,
      }));
      if (type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
    });
  } else if (path === '/device-chat') {
    broker.connect({
      send: text => socket.send(text), onClose: fn => socket.on('close', fn),
      onMessage: fn => socket.on('message', (data, binary) => {
        if (binary && Buffer.isBuffer(data)) fn(data);
        else fn(data.toString());
      }),
    });
  } else socket.close();
}

function api(storage: ReturnType<typeof cloudStorage>, broker: AttachmentBroker) {
  let dark = false, original = false;
  return async (request: IncomingMessage) => {
    const url = new URL(request.url!, 'http://127.0.0.1');
    switch (url.pathname) {
      case '/fixture/config': return { theme: dark ? 'dark' : 'light' };
      case '/fixture/image':
        dark = url.searchParams.get('theme') === 'dark';
        return { original, requests: broker.recoveryRequests };
      case '/devices': return { devices: [] };
      case '/devices/providers': return { providers: [] };
      case '/auth/me': return { id: 'discovery', email: 'discovery@example.test', role: 'user' };
      case '/lounge/ticket': return { ticket: 'fixture' };
      case '/sync/mind-map': {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const input: MapUpdate = JSON.parse(Buffer.concat(chunks).toString());
        if (input.have) original = input.have.includes(imageHash);
        return { ...storage, conflict: false, replicas: {} };
      }
      default: return {};
    }
  };
}

// Opt-in only. The isolated APK is driven by Native's own test script and must start with an empty cache.
if (serial) test('Android pans the map and retrieves the original from a live browser on double tap',
  async ({ page }) => {
    test.setTimeout(240_000);
    page.setDefaultTimeout(30_000);
    const broker = new AttachmentBroker();
    const storage = await sendPhoto(page, broker);
    const respond = api(storage, broker);
    const server = createServer(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(await respond(req)));
    });
    const sockets = new WebSocketServer({ server });
    sockets.on('connection', (socket, request) => pair(socket, request.url, broker));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const port = (server.address() as AddressInfo).port;
      const result = await promisify(execFile)(process.execPath, ['scripts/test-mind-map-android.mjs'], {
        cwd: resolve('../native'), windowsHide: true, env: {
          ...process.env, ANDROID_SERIAL: serial, MIND_MAP_IMAGE_PORT: String(port), MIND_MAP_OUTPUT: resolve(captures),
        },
      });
      console.log(result.stdout);
      expect(broker.recoveryRequests).toBe(2);
      expect(broker.relayFrames).toBeGreaterThan(0);
      for (const label of ['android-light-1.0', 'android-dark-1.3']) {
        const before = await rootPixels(page, label + '-before');
        const after = await rootPixels(page, label + '-after');
        expect(Math.abs(after.x - before.x - 85)).toBeLessThan(20);
        expect(Math.abs(after.y - before.y - 190)).toBeLessThan(25);
        await checkPhotoMotion(page, label);
      }
    } finally {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.close();
    }
  });
