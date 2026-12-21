import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { pair } from './attachment-android';
import { AttachmentBroker } from './lounge-attachments-support';
import { rejectImageAndRetry, sendImage, slowImage } from './lounge-image-source';
import { imageDevice } from './lounge-image-device';

async function coordinator(broker: AttachmentBroker) {
  const server = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ticket: 'fixture-ticket' }));
  });
  const sockets = new WebSocketServer({ server });
  const received = new Set<string>(), pending = new Set<string>();
  let client: WebSocket | undefined;
  sockets.on('connection', (socket, request) => {
    if (request.url !== '/lounge/socket') return pair(socket, request.url, broker);
    const send = (value: object) => socket.send(JSON.stringify(value));
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'authenticate') {
        client = socket;
        send({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' }, attachments: true,
          direct: true, receipts: true, imageReceipts: true, blocked: [] });
        send({ type: 'message', id: crypto.randomUUID(), sender: { id: 'bob', account: 'bob@example.test' },
          recipient: { id: 'alice', account: 'alice@example.test' }, text: '发给你两张图',
          images: [], receipts: true, sentAt: new Date().toISOString() });
      }
      if (frame.type === 'ping') send({ type: 'pong' });
      if (frame.type === 'watch') send({ type: 'contacts',
        contacts: frame.watch.map((id: string) => ({ id, online: true })) });
      if (frame.type === 'image-pending') pending.add(frame.id);
      if (frame.type === 'receipt') {
        received.add(frame.id);
        send({ type: 'receipt-confirm', id: frame.id, from: frame.to, to: 'alice', status: frame.status });
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { pending, received, port: (server.address() as AddressInfo).port,
    send: (message: object) => client!.send(JSON.stringify({ ...message, sentAt: new Date().toISOString() })),
    close: () => {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close(); server.close();
    } };
}

for (const [theme, font] of [['light', '1.0'], ['dark', '1.3']]) {
  test(`Android ${theme} at ${font} receives the same images as mobile web`, async ({ context, page }) => {
    test.setTimeout(180_000);
    const device = imageDevice(process.env.LOUNGE_ANDROID_SERIAL!);
    const broker = new AttachmentBroker();
    await broker.install(context);
    const small = await sendImage(page), large = await slowImage(page);
    const host = await coordinator(broker);
    const capture = (state: string) => device.capture(`${theme}-${font}-${state}`);
    try {
      await device.verify(host.port, font, async () => {
        if (theme === 'light') await device.tap('Light fixture');
        await device.tap('在线交流');
        await device.tap('与 bob 私聊');
        broker.holdRequests = true;
        host.send(small);
        await expect.poll(() => broker.waiting, { timeout: 12_000 }).toBe(1);
        await device.find('3.5 KB');
        await device.find('正在连接');
        await capture('connecting');
        await device.tap('取消');
        await device.find('重试');
        await capture('cancelled');
        expect(host.received.has(small.id)).toBe(false);
        await device.tap('重试');
        await expect.poll(() => broker.waiting).toBe(2);
        expect(new Set(broker.attachmentRequests).size).toBe(2);
        broker.rejectNext(); broker.resumeHeld();
        await expect.poll(() => host.received.has(small.id), { timeout: 20_000 }).toBe(true);
        await device.find('查看图片');
        const presence = (online: boolean) => host.send({ type: 'contacts', contacts: [{ id: 'bob', online }] });
        presence(false);
        broker.holdRequests = true;
        host.send(large.message);
        await rejectImageAndRetry(broker);
        await device.find('暂时无法接收');
        await capture('unavailable');
        broker.holdRequests = false;
        presence(true);
        await device.find('已接收 50%');
        expect(host.pending.has(large.message.id)).toBe(true);
        expect(host.received.has(large.message.id)).toBe(false);
        await capture('half');
        large.resume();
        await expect.poll(() => host.received.has(large.message.id), { timeout: 20_000 }).toBe(true);
        await device.find('查看图片', 2);
        await capture('received');
        await device.tap('返回聊天列表');
        await device.tap('返回发现');
        await device.find('在线交流');
      });
    } finally { large.resume(); host.close(); }
  });
}
