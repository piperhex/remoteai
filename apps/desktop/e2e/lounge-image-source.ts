import { expect, type Page } from '@playwright/test';
import type { LoungeAttachment } from '../../../shared/lounge/attachments';
import type {} from './lounge-harness';
import { pixel, setupLounge } from './lounge-support';
import type { AttachmentBroker } from './lounge-attachments-support';

export async function rejectImageAndRetry(broker: AttachmentBroker) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect.poll(() => broker.waiting).toBe(1);
    broker.rejectNext();
  }
}

export async function enter(page: Page, mode: string, enlarged = false, previews = false) {
  const mobile = mode === 'mobile';
  if (mobile) await page.setViewportSize({ width: enlarged ? 360 : 393, height: 873 });
  else if (enlarged) await page.setViewportSize({ width: 960, height: 720 });
  if (enlarged) await page.addInitScript(() => {
    localStorage.setItem('codex-switch:global-font-size', '18');
    localStorage.setItem('codex-switch.web.theme.v1', 'dark');
  });
  const web = mode === 'web' || mobile;
  const lounge = await setupLounge(page, web);
  await page.goto(web ? 'http://127.0.0.1:1486/web/'
    : `/e2e/lounge-harness.html?mode=${mode}${enlarged ? '&dark' : ''}`);
  await lounge.ready();
  if (enlarged) await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  lounge.frame({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' }, attachments: true,
    direct: true, receipts: true, imageReceipts: true, imagePreviewV1: previews, blocked: [] });
  if (mobile) {
    await page.getByRole('tab', { name: '发现', exact: true }).click();
    await page.locator('.discovery-lounge').click();
  } else await page.getByRole('button', { name: '在线交流', exact: true }).click();
  lounge.private('发给你两张图');
  await page.getByRole('button', { name: '与 bob 私聊', exact: true }).filter({ visible: true }).click();
  return lounge;
}

export async function sendImage(page: Page) {
  const sender = await enter(page, 'local');
  const buffer = Buffer.alloc(3617);
  Buffer.from(pixel.split(',')[1], 'base64').copy(buffer);
  await page.locator('.lounge-composer input[accept]').setInputFiles({
    name: 'image.png', mimeType: 'image/png', buffer,
  });
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect.poll(() => sender.sent.length).toBe(1);
  const { attachments } = sender.sent[0] as typeof sender.sent[0] & { attachments: LoungeAttachment[] };
  return incomingImage(attachments[0]);
}

export function incomingImage(file: LoungeAttachment) {
  return { type: 'message', id: crypto.randomUUID(), sender: { id: 'bob', account: 'bob@example.test' },
    recipient: { id: 'alice', account: 'alice@example.test' }, receipts: true, text: '', images: [],
    sentAt: new Date().toISOString(),
    attachments: [{ ...file, grant: JSON.stringify({ id: file.id, device: file.device, size: file.size }) }] };
}

/** Hold the sender's second range read. The receiver still uses the actual encrypted connection and image store. */
export async function slowImage(page: Page) {
  let resume!: () => void;
  const ready = new Promise<void>(resolve => { resume = resolve; });
  await page.exposeFunction('allowSecondRange', () => ready);
  const data = Buffer.alloc(384 * 1024);
  Buffer.from(pixel.split(',')[1], 'base64').copy(data);
  const file = await page.evaluate(encoded => {
    const bytes = atob(encoded);
    const fixture = window as typeof window & { allowSecondRange(): Promise<void> };
    const { attachments } = fixture.loungeFixture.controller.attachments.prepare({
      text: '', images: [], to: 'bob',
      files: [{ name: 'image.png', size: bytes.length, mime: 'image/png', read: async (offset, length) => {
        if (offset) await fixture.allowSecondRange();
        return btoa(bytes.slice(offset, offset + length));
      } }],
    });
    return attachments![0];
  }, data.toString('base64'));
  return { message: incomingImage({ ...file, kind: 'image' }), resume, data };
}
