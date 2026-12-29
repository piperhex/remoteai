import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { pair } from './attachment-android';
import { AttachmentBroker } from './lounge-attachments-support';
import { enter, rejectImageAndRetry, sendImage, slowImage } from './lounge-image-source';
import { imageDevice } from './lounge-image-device';
import { galleryMessages, galleryPictures } from './lounge-gallery-support';
import { nativePreviewReader, previewSource, type OutgoingImage } from './lounge-image-preview-source';

function sendingProbe(group: boolean) {
  const reader = nativePreviewReader(group);
  let requested = 0, preparation = 0;
  function handle(frame: { type: 'image-targets'; id: string; to?: string } | ({ type: 'message' } & OutgoingImage),
    send: (value: object) => void) {
    if (frame.type === 'image-targets' && frame.to === (group ? undefined : 'bob')) {
      requested = Date.now();
      send({ type: 'image-targets', id: frame.id, keys: reader.targets });
    }
    if (frame.type === 'message' && Array.isArray(frame.attachments) && frame.attachments.length) {
      preparation = Date.now() - requested;
      reader.receive(frame);
      if (group) send({ type: 'accepted', id: frame.id, sentAt: new Date().toISOString(),
        attachments: frame.attachments });
    }
  }
  return { handle, reader, preparation: () => preparation };
}

function fixtureServer(original: string | undefined, group: boolean) {
  return createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/fixture-image' && original) {
      res.end(JSON.stringify({ uri: 'data:image/png;base64,' + original, group }));
      return;
    }
    res.end(JSON.stringify({ ticket: 'fixture-ticket' }));
  });
}

async function coordinator(broker: AttachmentBroker, original?: string, group = false) {
  const probe = sendingProbe(group);
  const server = fixtureServer(original, group);
  const sockets = new WebSocketServer({ server });
  const received = new Set<string>(), pending = new Set<string>();
  let client: WebSocket | undefined;
  let imageKey = '';
  sockets.on('connection', (socket, request) => {
    if (request.url !== '/lounge/socket') return pair(socket, request.url, broker);
    const send = (value: object) => socket.send(JSON.stringify(value));
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'authenticate') {
        client = socket;
        imageKey = group ? frame.groupImageKeyV1 : frame.imageKeyV1;
        send({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' }, attachments: true,
          direct: true, receipts: true, imageReceipts: true, imagePreviewV1: broker.binaryImages, blocked: [] });
        send({ type: 'message', id: crypto.randomUUID(), sender: { id: 'bob', account: 'bob@example.test' },
          recipient: { id: 'alice', account: 'alice@example.test' }, text: '发给你两张图',
          images: [], receipts: true, sentAt: new Date().toISOString() });
      }
      if (frame.type === 'ping') send({ type: 'pong' });
      if (frame.type === 'image-targets' || frame.type === 'message') probe.handle(frame, send);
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
  return { pending, received, reader: probe.reader, imageKey: () => imageKey, preparation: probe.preparation,
    port: (server.address() as AddressInfo).port,
    send: (message: object) => client!.send(JSON.stringify({ ...message, sentAt: new Date().toISOString() })),
    close: () => {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close(); server.close();
    } };
}

for (const scope of ['direct', 'group']) {
  test(`Android sends a ${scope} preview and original`, async ({ context, page }) => {
    test.setTimeout(120_000);
    const device = imageDevice(process.env.LOUNGE_ANDROID_SERIAL!);
    const broker = new AttachmentBroker();
    broker.binaryImages = true;
    await broker.install(context);
    await enter(page, 'local');
    const source = await previewSource(page);
    const host = await coordinator(broker, source.original, scope === 'group');
    try {
      await device.verify(host.port, '1.0', async () => {
        await device.tap('在线交流');
        await device.tap('与 bob 私聊');
        await device.tap('返回聊天列表');
        await device.tap('返回发现');
        await device.tap('Send fixture image');
        await expect.poll(() => !!host.reader.sent(), { timeout: 15_000 }).toBe(true);
        expect(host.reader.sent()!.to).toBe(scope === 'group' ? undefined : 'bob');
        const diagnostic = `Sent after ${host.preparation()} ms for ${host.reader.targets.length} recipients`;
        console.log(diagnostic);
        test.info().annotations.push({ type: 'Preparation', description: diagnostic });
        expect(host.reader.width(host.imageKey()), diagnostic).toBe(180);
        expect(broker.binaryRecords).toBe(0);
        const [file] = host.reader.sent()!.attachments;
        const grant = JSON.stringify({ id: file.id, device: file.device, size: file.size });
        const data = await page.evaluate(image => window.loungeFixture.controller.attachments.image(image),
          { ...file, grant });
        expect(data.split(',')[1] === source.original).toBe(true);
        expect(broker.binaryRecords).toBeGreaterThan(1);
      });
    } finally { source.resume(); host.close(); }
  });
}

for (const [theme, font] of [['light', '1.0'], ['dark', '1.3']]) {
  test(`Android ${theme} at ${font} pages through lounge photos by touch and hardware keys`, async ({ page }) => {
    test.setTimeout(180_000);
    const device = imageDevice(process.env.LOUNGE_ANDROID_SERIAL!);
    const images = await galleryPictures(page);
    const [group, first, other, text, last] = galleryMessages(images);
    const host = await coordinator(new AttachmentBroker());
    const capture = async (name: string, previous: boolean, next: boolean) => {
      const left = await device.find('上一个', 1, previous);
      const right = await device.find('下一个', 1, next);
      const { width, height } = await device.capture(`gallery-${theme}-${font}-${name}`);
      expect(left[1]).toBe(right[1]); expect(left[2]).toBeLessThan(right[0]);
      expect(Math.abs(left[0] - (width - right[2]))).toBeLessThanOrEqual(1);
      expect(Math.abs((left[1] + left[3]) / 2 - height / 2)).toBeLessThanOrEqual(1);
    };
    try {
      await device.verify(host.port, font, async () => {
        if (theme === 'light') await device.tap('Light fixture');
        await device.tap('在线交流'); await device.tap('与 bob 私聊');
        host.send(group); host.send({ ...first, images: [images[0]] });
        await device.tap('查看图片');
        await capture('single', false, false);
        host.send(other); host.send(text); host.send({ ...last, images: images.slice(1) });
        await capture('first', false, true);
        await device.press('DPAD_RIGHT'); await capture('middle', true, true);
        await device.tap('下一个'); await capture('last', true, false);
        await device.press('DPAD_LEFT'); await device.find('下一个', 1, true);
        await device.tap('上一个'); await device.find('上一个', 1, false);
        await device.tap('返回聊天'); await device.find('查看图片');
        await device.tap('添加内容'); await device.tap('历史记录');
        await device.tap('查看图片'); await device.find('上一个');
        await device.press('DPAD_LEFT'); await device.press('DPAD_LEFT');
        await device.find('上一个', 1, false);
        await device.press('DPAD_RIGHT'); await capture('history', true, true);
        await device.press('BACK'); await device.find('历史记录');
        await device.tap('返回聊天'); await device.find('返回聊天列表');
      });
    } finally { host.close(); }
  });

  test(`Android ${theme} at ${font} shows a preview before receiving original bytes`, async ({ context, page }) => {
    test.setTimeout(180_000);
    const device = imageDevice(process.env.LOUNGE_ANDROID_SERIAL!);
    const broker = new AttachmentBroker();
    broker.binaryImages = true;
    broker.holdRequests = true;
    await broker.install(context);
    await enter(page, 'local');
    const source = await previewSource(page);
    const host = await coordinator(broker);
    const capture = (state: string) => device.capture(`${theme}-${font}-${state}`);
    try {
      await device.verify(host.port, font, async () => {
        if (theme === 'light') await device.tap('Light fixture');
        await device.tap('在线交流');
        await device.tap('与 bob 私聊');
        const message = await source.message(host.imageKey());
        host.send(message);
        await expect.poll(() => broker.waiting, { timeout: 12_000 }).toBe(1);
        await device.find('正在连接');
        expect(host.pending.has(message.id)).toBe(true);
        expect(host.received.has(message.id)).toBe(false);
        await capture('thumbnail');
        await device.tap('取消');
        await device.find('重试');
        await capture('retry');
        await device.tap('重试');
        await expect.poll(() => broker.waiting).toBe(2);
        broker.resumeHeld();
        await device.find('已接收');
        expect(new Set(broker.imageSessions).size).toBe(1);
        expect(broker.binaryRecords).toBeGreaterThan(0);
        expect(host.received.has(message.id)).toBe(false);
        await capture('streaming');
        source.resume();
        await expect.poll(() => host.received.has(message.id), { timeout: 25_000 }).toBe(true);
        await device.find('查看图片');
        await capture('original');
        await device.tap('返回聊天列表');
        await device.tap('返回发现');
        await device.find('在线交流');
      });
    } finally { source.resume(); host.close(); }
  });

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
