import { mkdir, copyFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const directory = (path) => fileURLToPath(new URL(path, import.meta.url));
const shared = directory('../../../docs/assets/');
const media = directory('../media/');
const destination = directory('../public/media/');
const images = JSON.parse(await readFile(directory('../src/lib/screenshots.json'), 'utf8'));
const sharedImages = new Set([
  'conversations', 'providers', 'dream-skin', 'skills', 'two-factor', 'floating-usage-expanded',
]);
const source = (name) => sharedImages.has(name) ? shared + 'codex-switch-' + name + '.png' : media + name + '.png';

await mkdir(destination, { recursive: true });
for (const [name, [width, height]] of Object.entries(images)) {
  const photo = sharp(source(name));
  const info = await photo.metadata();
  if (info.width !== width || info.height !== height) {
    throw new Error('Update the screenshot dimensions for ' + name + ' in src/lib/screenshots.json');
  }
  await photo.clone().webp({ quality: 93, smartSubsample: true }).toFile(destination + name + '.webp');
  if (width > 800) {
    await photo.resize(800).webp({ quality: 88 }).toFile(destination + name + '-small.webp');
  }
}

const logo = sharp(shared + 'codex-switch-logo.png');
for (const [name, size] of [['logo', 192], ['favicon', 48]]) {
  await logo.clone().resize(size, size).png().toFile(destination + name + '.png');
}
for (const format of ['mp4', 'webm']) {
  const name = 'remote-ai-tour.' + format;
  await copyFile(media + name, destination + name);
}
await sharp(media + 'tour-poster.png').resize(1440).webp({ quality: 90 }).toFile(destination + 'tour-poster.webp');

const backdrop = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
  <defs><linearGradient id="sky" x2="100%" y2="100%">
    <stop stop-color="#f9fcf7"/><stop offset="1" stop-color="#ccebb9"/>
  </linearGradient></defs>
  <rect width="1200" height="630" fill="url(#sky)"/>
  <text x="146" y="103" fill="#121c17" font-family="Arial,sans-serif"
    font-size="51" font-weight="bold" letter-spacing="-2">Remote AI</text>
</svg>`);
await sharp(backdrop).composite([
  { input: await logo.resize(80).png().toBuffer(), left: 50, top: 38 },
  { input: await sharp(source('review')).resize(716).png().toBuffer(), left: 55, top: 141 },
  { input: await sharp(source('phone')).resize(260).png().toBuffer(), left: 847, top: 34 },
]).png({ palette: true }).toFile(destination + 'social-preview.png');
console.log('Prepared responsive screenshots, product tour and share artwork.');
