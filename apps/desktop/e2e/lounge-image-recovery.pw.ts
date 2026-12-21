import { test, expect, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { pixel } from './lounge-support';
import { AttachmentBroker } from './lounge-attachments-support';
import { enter, rejectImageAndRetry, sendImage, slowImage } from './lounge-image-source';
import type { LoungeAttachment } from '../../../shared/lounge/attachments';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

async function capture(page: Page, mode: string, state: string) {
  await expect(page.locator('.adm-toast-wrap:visible')).toHaveCount(0);
  const clipped = await page.locator('.lounge-image-transfer:visible, .lounge-image-status:visible')
    .evaluateAll(elements => elements.filter(element => {
      const { left, right } = element.getBoundingClientRect();
      return left < 0 || right > innerWidth || element.scrollWidth > element.clientWidth + 1;
    }).map(element => element.className));
  expect(clipped).toEqual([]);
  const theme = await page.locator('html').getAttribute('data-theme');
  await page.screenshot({ caret: 'initial', style: 'textarea { caret-animation: manual; }',
    path: `../../.codex-tmp/lounge-recovery/${mode}-${theme ?? 'light'}-${state}.png` });
}

for (const state of ['stalled', 'failed']) test(
  `a ${state} image resolves as soon as another window saves it for this account`,
  async ({ page, context, browser }) => {
    const broker = new AttachmentBroker();
    const receiving = await browser.newContext();
    try {
      await broker.install(context); await broker.install(receiving);
      const message = await sendImage(page);
      const first = await receiving.newPage(), second = await receiving.newPage();
      const viewer = await enter(first, 'local'), other = await enter(second, 'local');
      broker.holdRequests = true;
      viewer.frame(message);
      await expect.poll(() => broker.waiting).toBe(1);
      const transfer = first.locator('.lounge-image-transfer');
      await expect(transfer).toBeVisible();
      if (state === 'failed') {
        await rejectImageAndRetry(broker);
        await expect(transfer.getByRole('alert')).toBeVisible();
      }
      broker.holdRequests = false;
      other.frame(message);
      const delivered = (target: typeof viewer) =>
        target.receipts.some(f => f.type === 'receipt' && f.id === message.id);
      await expect.poll(() => delivered(other)).toBe(true);
      await expect(first.locator('.lounge-image img')).toHaveJSProperty('naturalWidth', 32);
      await expect.poll(() => delivered(viewer)).toBe(true);
      expect(broker.waiting).toBe(state === 'stalled' ? 1 : 0);
    } finally { await receiving.close(); }
  });

test('cancel permits an immediate image retry and ignores a late answer', async ({ page, context, browser }) => {
  const broker = new AttachmentBroker();
  const receiving = await browser.newContext();
  try {
    await broker.install(context); await broker.install(receiving);
    const message = await sendImage(page);
    const client = await receiving.newPage(), viewer = await enter(client, 'local');
    broker.holdRequests = true;
    viewer.frame(message);
    const transfer = client.locator('.lounge-image-transfer');
    await expect.poll(() => broker.waiting).toBe(1);
    await transfer.getByRole('button', { name: '取消' }).click();
    await capture(client, 'local', 'cancelled');
    await transfer.getByRole('button', { name: '重试' }).click();
    await expect.poll(() => broker.waiting).toBe(2);
    expect(new Set(broker.attachmentRequests).size).toBe(2);
    broker.rejectNext();
    broker.resumeHeld();
    await expect(client.locator('.lounge-image img')).toHaveJSProperty('naturalWidth', 32);
    expect(broker.attachmentRequests).toHaveLength(2);
    await expect.poll(() => viewer.receipts.some(f => f.type === 'receipt' && f.id === message.id)).toBe(true);
  } finally { await receiving.close(); }
});

test('an interrupted second chunk retries once without saving or acknowledging a partial photo',
  async ({ page, context, browser }) => {
    const broker = new AttachmentBroker();
    const receiving = await browser.newContext();
    await broker.install(context);
    await enter(page, 'local');
    const large = await slowImage(page);
    try {
      await broker.install(receiving);
      const client = await receiving.newPage(), target = await enter(client, 'remote');
      const delivered = () => target.receipts.some(f => f.id === large.message.id && f.type === 'receipt');
      const card = client.locator('.lounge-image-transfer');
      const image = client.locator('.lounge-image img');
      target.frame(large.message);
      await expect(card).toContainText('已接收 50%');
      broker.holdRequests = true;
      broker.disconnectPairs();
      await expect.poll(() => broker.waiting).toBe(1);
      await expect(card).toContainText('正在连接');
      await expect(image).toHaveCount(0);
      expect(delivered()).toBe(false);
      broker.resumeHeld();
      await expect(card).toContainText('已接收 50%');
      expect(delivered()).toBe(false);
      large.resume();
      await expect(image).toHaveJSProperty('naturalWidth', 32);
      await expect.poll(delivered).toBe(true);
      const uri = await image.getAttribute('src');
      expect(Buffer.from(uri!.split(',')[1], 'base64').equals(large.data)).toBe(true);
      expect(new Set(broker.attachmentRequests).size).toBe(2);
      expect(broker.attachmentRequests).toHaveLength(2);
    } finally { large.resume(); await receiving.close(); }
  });

test('finishing a photo does not pull a mobile reader away from older messages',
  async ({ page, context, browser }) => {
    const broker = new AttachmentBroker();
    await broker.install(context);
    await enter(page, 'local');
    const large = await slowImage(page);
    const receiving = await browser.newContext();
    try {
      await broker.install(receiving);
      const client = await receiving.newPage(), target = await enter(client, 'mobile');
      await client.setViewportSize({ width: 320, height: 844 });
      const list = client.locator('.lounge-conversation');
      for (let index = 1; index <= 24; index++) target.private(`第 ${index} 条聊天记录`);
      await expect(list.locator('.lounge-message')).toHaveCount(25);
      target.frame({ ...large.message, sentAt: new Date().toISOString() });
      const card = list.locator('.lounge-image-transfer');
      await expect(card).toContainText('已接收 50%');
      await expect(card).toBeInViewport();
      await list.hover();
      await client.mouse.wheel(0, -1000);
      const latest = client.getByRole('button', { name: '回到最新消息', exact: true });
      await expect(latest).toBeVisible();
      const position = await list.evaluate(node => node.scrollTop);
      large.resume();
      const image = list.locator('.lounge-received-image img');
      await expect(image).toHaveJSProperty('naturalWidth', 32);
      await expect.poll(() => target.receipts.some(f => f.id === large.message.id && f.type === 'receipt')).toBe(true);
      expect(await list.evaluate(node => node.scrollTop)).toBe(position);
      await expect(image).not.toBeInViewport();
      await latest.click();
      await expect(image).toBeInViewport();
    } finally { large.resume(); await receiving.close(); }
  });

async function verifyTyping(page: Page, mode: string) {
  const retry = page.locator('.lounge-image-status').getByRole('button', { name: '重试' });
  await retry.focus();
  await expect(retry).toBeFocused();
  await expect(retry).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const draft = page.getByRole('textbox', { name: '消息', exact: true });
  await draft.fill('我等一下');
  await draft.press('ArrowLeft');
  await expect(draft).toBeFocused();
  await expect(draft).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  expect(await draft.evaluate(node => (node as HTMLTextAreaElement).selectionStart)).toBe(3);
  await capture(page, mode, 'typing');
  await draft.fill('');
}

async function verifySmallImage(client: Page, broker: AttachmentBroker, mode: string) {
  const transfer = client.locator('.lounge-image-transfer');
  await expect.poll(() => broker.waiting).toBe(1);
  await expect(transfer).toContainText('3.5 KB');
  await expect(transfer).toContainText('正在连接');
  await expect(transfer).not.toContainText('0%');
  await capture(client, mode, 'connecting');
  await transfer.getByRole('button', { name: '取消' }).click();
  await expect(transfer.getByRole('button', { name: '重试' })).toBeVisible();
  await capture(client, mode, 'cancelled');
  await verifyTyping(client, mode);
  broker.rejectNext();
  await transfer.getByRole('button', { name: '重试' }).click();
  await expect.poll(() => broker.waiting).toBe(1);
  broker.holdRequests = false;
  broker.rejectNext();
  await expect(client.locator('.lounge-image img')).toHaveJSProperty('naturalWidth', 32);
  expect(broker.attachmentRequests).toHaveLength(3);
}

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  for (const enlarged of [false, true]) test(
    `${mode} ${enlarged ? 'narrow dark' : 'light'}: receives images after a temporary outage with chunk progress`,
    async ({ page, context, browser }) => {
      const broker = new AttachmentBroker();
      const receiving = await browser.newContext();
      try {
        await broker.install(context); await broker.install(receiving);
        const small = await sendImage(page);
        const large = await slowImage(page);
        const client = await receiving.newPage(), target = await enter(client, mode, enlarged);
        const transfer = client.locator('.lounge-image-transfer');
        const images = client.locator('.lounge-message:not(.is-own) .lounge-image img');
        broker.holdRequests = true;
        target.frame({ ...small, sentAt: new Date().toISOString() });
        await verifySmallImage(client, broker, mode);
        target.contact(false);
        broker.holdRequests = true;
        target.frame({ ...large.message, sentAt: new Date().toISOString() });
        await rejectImageAndRetry(broker);
        await expect(transfer.getByRole('alert')).toBeVisible();
        await capture(client, mode, 'offline');
        broker.holdRequests = false;
        target.contact(true);
        await expect(transfer).toContainText('已接收 50%');
        await expect(transfer.getByRole('progressbar')).toHaveJSProperty('value', 0.5);
        const delivered = () => target.receipts.some(f => f.id === large.message.id && f.type === 'receipt');
        expect(delivered()).toBe(false);
        await capture(client, mode, 'half');
        large.resume();
        await expect(images).toHaveCount(2);
        await expect(images.last()).toHaveJSProperty('naturalWidth', 32);
        await expect.poll(delivered).toBe(true);
        const uri = await images.last().getAttribute('src');
        expect(Buffer.from(uri!.split(',')[1], 'base64').equals(large.data)).toBe(true);
        await capture(client, mode, 'received');
      } finally { await receiving.close(); }
    });

  test(`${mode}: historical image retries from restarted sender and remains available offline`,
    async ({ page, context, browser }) => {
      const broker = new AttachmentBroker(); await broker.install(context);
      const sender = await enter(page, mode);
      sender.acknowledge(false);
      await page.locator('.lounge-composer input[accept]').setInputFiles({ name: 'history.png',
        mimeType: 'image/png', buffer: Buffer.from(pixel.split(',')[1], 'base64') });
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect.poll(() => sender.sent.length).toBe(1);
      const file = (sender.sent[0] as typeof sender.sent[0] & { attachments: LoungeAttachment[] }).attachments[0];
      sender.frame({ type: 'image-pending', from: 'bob', to: 'alice', id: sender.sent[0].id, status: 'delivered' });
      const status = page.locator('.lounge-message.is-own .lounge-delivery');
      await expect(status.getByRole('img', { name: '等待对方接收' })).toBeVisible();
      await expect(status.getByRole('img', { name: '对方已收到' })).toBeVisible();
      await capture(page, mode, 'image-pending');
      await page.close();

      const receivingContext = await browser.newContext();
      try {
        await broker.install(receivingContext);
        const receiving = await receivingContext.newPage();
        const target = await enter(receiving, mode);
        const id = crypto.randomUUID();
        target.frame({ type: 'message', id, sender: { id: 'bob', account: 'bob@example.test' },
          recipient: { id: 'alice', account: 'alice@example.test' }, receipts: true, text: '', images: [],
          sentAt: new Date(Date.now() - 30 * 86400_000).toISOString(),
          attachments: [{ ...file, grant: JSON.stringify({ id: file.id, device: file.device }) }] });
        const failed = receiving.locator('.lounge-image-transfer');
        await expect(failed.getByRole('alert')).toBeVisible();
        await expect.poll(() => target.receipts.some(f => f.type === 'image-pending' && f.id === id)).toBe(true);
        expect(target.receipts.some(f => f.type === 'receipt' && f.id === id)).toBe(false);
        await capture(receiving, mode, 'unavailable');

        const restarted = await context.newPage();
        await enter(restarted, mode);
        const before = broker.relayFrames;
        await failed.getByRole('button', { name: '重试' }).click();
        const image = receiving.locator('.lounge-message:not(.is-own) .lounge-image img').first();
        await expect(image).toBeVisible();
        await expect(image).toHaveJSProperty('naturalWidth', 32);
        await expect.poll(() => target.receipts.some(f => f.type === 'receipt' && f.id === id)).toBe(true);
        const uri = await image.getAttribute('src');
        expect(uri).toBe(pixel);
        expect(broker.recoveryRequests).toBeGreaterThan(0);
        expect(broker.relayFrames).toBeGreaterThan(before);
        await capture(receiving, mode, 'restored');
        await restarted.close();
        await receiving.reload();
        if (mode === 'mobile') {
          await receiving.getByRole('tab', { name: '发现', exact: true }).click();
          await receiving.locator('.discovery-lounge').click();
        } else await receiving.getByRole('button', { name: '在线交流', exact: true }).click();
        await receiving.getByRole('button', { name: '与 bob 私聊', exact: true }).filter({ visible: true }).click();
        await expect(image).toHaveAttribute('src', uri!);
      } finally { await receivingContext.close(); }
    });
}
