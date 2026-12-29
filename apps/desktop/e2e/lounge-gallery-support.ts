import type { Page } from '@playwright/test';

export async function galleryPictures(page: Page) {
  return page.evaluate(() => [
    ['#7ccdcc', '#ffdf9a', '#328894', '#145662'],
    ['#9da7e7', '#ffb597', '#816eae', '#393664'],
    ['#6ca8d0', '#ffd8a0', '#5483aa', '#173e5b'],
  ].map(([sky, light, hills, shore], index) => {
    const canvas = document.createElement('canvas');
    canvas.width = 840; canvas.height = 540;
    const context = canvas.getContext('2d')!;
    const gradient = context.createLinearGradient(0, 0, 0, 540);
    gradient.addColorStop(0, sky); gradient.addColorStop(0.62, light); gradient.addColorStop(1, hills);
    context.fillStyle = gradient; context.fillRect(0, 0, 840, 540);
    context.fillStyle = '#fffae0'; context.beginPath();
    context.arc(590 - index * 160, 175 + 30 * index, 64, 0, Math.PI * 2); context.fill();
    context.fillStyle = hills;
    context.fill(new Path2D('M0 158 L243 291 L333 257 L475 333 L840 186 V348 H0Z'));
    context.fillStyle = shore;
    context.fill(new Path2D('M0 245 L295 348 H0Z M840 272 L609 348 H840Z M0 470 Q520 570 840 402 V540 H0Z'));
    context.fillStyle = '#fff6e0';
    context.fill(new Path2D('M393 302 V410 H338Z M404 342 V410 H442Z'));
    context.fillStyle = shore;
    context.fill(new Path2D('M324 418 H456 L431 437 H350Z'));
    context.fillStyle = '#fff'; context.font = '600 32px sans-serif';
    context.fillText(`0${index + 1} / 03`, 48, 70);
    return canvas.toDataURL();
  }));
}

export function galleryMessages(images: string[]) {
  const bob = { id: 'bob', account: 'bob@example.test' };
  const alice = { id: 'alice', account: 'alice@example.test' };
  const other = { id: 'other', account: 'other@example.test' };
  const start = Date.now();
  const photo = (offset: number, pictures: string[], sender = bob) => ({
    type: 'message', id: crypto.randomUUID(), text: '', sender, recipient: alice,
    sentAt: new Date(start + offset).toISOString(), images: pictures,
  });
  return [
    { ...photo(0, [images[2]]), recipient: undefined },
    { ...photo(1, [images[0], images[1]]), text: '湖边的日落' },
    photo(2, [images[2]], other),
    { ...photo(3, []), text: '再发一张' },
    { ...photo(4, [images[2]]), text: '蓝色的湖面' },
  ];
}
