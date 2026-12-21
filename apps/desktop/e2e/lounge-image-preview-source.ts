import type { Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { x25519 } from '@noble/curves/ed25519';
import { incomingImage } from './lounge-image-source';
import type { LoungeAttachment } from '../../../shared/lounge/attachments';
import type { ImagePreviewPacket } from '../../../shared/lounge/imagePreviewCipher';

const { sealPreview, openPreview } = createRequire(import.meta.url)('../../../shared/lounge/imagePreviewCipher') as
  typeof import('../../../shared/lounge/imagePreviewCipher');

export interface OutgoingImage {
  id: string;
  to?: string;
  attachments: LoungeAttachment[];
  imagePreview?: ImagePreviewPacket;
}

function createKeys() {
  const secret = new Uint8Array(randomBytes(32));
  return { secret, publicKey: Buffer.from(x25519.getPublicKey(secret)).toString('hex') };
}

/** Open the exact preview produced on the physical sender before requesting its original. */
export function nativePreviewReader(group: boolean) {
  const keys = createKeys();
  const targets = group ? Array.from({ length: 63 }, () => createKeys().publicKey) : [];
  targets.push(keys.publicKey);
  let outgoing: OutgoingImage | undefined;
  return { targets, sent: () => outgoing,
    receive: (frame: OutgoingImage) => { outgoing ??= frame; },
    width(senderKey: string) {
      if (!outgoing?.imagePreview) return;
      const { id, to, attachments: files, imagePreview: packet } = outgoing;
      let width: number | undefined;
      openPreview(keys, { sender: 'alice', id, to, files }, { senderKey, nonce: packet.nonce,
        box: packet.boxes[keys.publicKey], thumbnails: packet.thumbnails },
      (_file, _root, thumbnail) => { width = thumbnail?.width; });
      return width;
    } };
}

/** A deterministic canvas provides distinct visible content, with a larger original for byte checks. */
export async function previewSource(page: Page) {
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const gate = 'source_' + crypto.randomUUID();
  await page.exposeFunction(gate, () => wait);
  const { file, original, small } = await page.evaluate(name => {
    const canvas = document.createElement('canvas');
    canvas.width = 720; canvas.height = 448;
    const ctx = canvas.getContext('2d')!;
    const sky = ctx.createLinearGradient(0, 0, 0, 448);
    for (const [i, c] of ['#756eaf', '#f58e79', '#ffd184', '#7ec0ce', '#155879'].entries()) sky.addColorStop(i / 4, c);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 720, 448);
    ctx.fillStyle = '#ffecb4';
    ctx.beginPath(); ctx.arc(470, 161, 67, 0, 2 * Math.PI); ctx.fill();
    const fill = (color: string, path: string) => { ctx.fillStyle = color; ctx.fill(new Path2D(path)); };
    fill('#796a92', 'M0 105 L130 160 L224 128 L407 227 H0Z M720 107 L640 166 L585 159 L490 227 H720Z');
    fill('#514e78', 'M0 157 L210 224 L264 213 L362 249 H0Z M720 149 L534 240 H720Z');
    fill('#213e61', 'M0 178 L159 244 L258 257 H0Z M720 205 L587 259 H720Z');
    fill('#fff4d4', 'M395 225 L392 327 L337 327Z M400 254 L400 328 L436 328Z');
    fill('#392e59', 'M323 333 H448 L423 350 H349Z');
    const thumb = document.createElement('canvas');
    thumb.width = 180; thumb.height = 112;
    thumb.getContext('2d')!.drawImage(canvas, 0, 0, 180, 112);
    // Keep the same image visually, adding fine texture for a multi-chunk PNG.
    const pixels = ctx.getImageData(0, 0, 720, 448);
    let seed = 593;
    for (let i = 0; i < pixels.data.length; i++) if (i % 4 !== 3) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      pixels.data[i] += (seed >>> 28) - 8;
    }
    ctx.putImageData(pixels, 0, 0);
    const original = canvas.toDataURL().split(',')[1];
    const data = atob(original);
    const fixture = window as typeof window & Record<string, () => Promise<void>>;
    const file = window.loungeFixture.controller.attachments.prepare({ text: '', to: 'bob', images: [],
      files: [{ name: 'sail.png', size: data.length, mime: 'image/png', read: async (offset, length) => {
        if (offset) await fixture[name]();
        return btoa(data.slice(offset, offset + length));
      } }] }).attachments![0];
    return { original, file, small: thumb.toDataURL('image/jpeg', 0.7).split(',')[1] };
  }, gate);
  const message = incomingImage({ ...file, kind: 'image' });
  const keys = createKeys();
  return { resume, original, message: async (key: string) => {
    const binding = { sender: message.sender.id, to: message.recipient.id, files: message.attachments, id: message.id };
    const packet = await sealPreview(keys, binding, { root: randomBytes(32), nonce: randomBytes(24), targets: [key],
      thumbnails: new Map([[file.id, Buffer.from(small, 'base64')]]) });
    if (!packet) throw new Error('Missing image preview for the recipient');
    return { ...message, sentAt: new Date().toISOString(), imagePreview: { senderKey: keys.publicKey,
      nonce: packet.nonce, box: packet.boxes[key], thumbnails: packet.thumbnails } };
  } };
}
