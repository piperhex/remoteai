import { expect, test, type Locator } from '@playwright/test';

test.use({ deviceScaleFactor: 2 });

async function headingInkCenters(heading: Locator) {
  const png = await heading.screenshot({ scale: 'device' });
  return heading.evaluate(async (element, base64) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const left = element.getBoundingClientRect().left;
    // Measure the painted strokes. Font boxes alone cannot detect an optically low counter or clock.
    return Array.from(element.querySelectorAll('strong, small > svg, small > span'), node => {
      const box = node.getBoundingClientRect();
      const start = Math.max(0, Math.round((box.left - left) * devicePixelRatio));
      const end = Math.min(canvas.width, Math.round((box.right - left) * devicePixelRatio));
      let sum = 0;
      let count = 0;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = start; x < end; x++) {
          if (data[(y * canvas.width + x) * 4 + 1] >= 150) continue;
          sum += y;
          count++;
        }
      }
      return sum / count / devicePixelRatio;
    });
  }, png.toString('base64'));
}

async function centers(items: Locator) {
  return items.evaluateAll(nodes => nodes.map(node => {
    const { top, height } = node.getBoundingClientRect();
    return top + height / 2;
  }));
}

const previews = [
  { plan: 'plus', cards: 1, windows: ['5小时', '7天'], remaining: ['72%', '57%'] },
  { plan: 'pro', cards: 3, windows: ['7天'], remaining: ['38%'] },
  { plan: 'free', cards: 0, windows: ['7天'], remaining: ['53%'] },
];

for (const { plan, cards, windows, remaining } of previews) {
  test(`aligns the ${plan} pet quota preview`, async ({ page }) => {
    await page.goto('/pet-preview.html?plan=' + plan, { waitUntil: 'commit' });
    await page.waitForURL(url => url.pathname === '/', { waitUntil: 'domcontentloaded' });
    for (const size of [14, 24]) {
      if (size === 24) {
        await page.evaluate(() => localStorage.setItem('codex-switch:global-font-size', '24'));
        await page.reload({ waitUntil: 'domcontentloaded' });
      }
      const tray = page.locator('.companion-pet-usage-tray[data-kind="quota"]');
      const heading = tray.locator('.companion-pet-usage-heading');
      const cardsLabel = heading.getByRole('img', { name: /重置卡/ });
      if (cards) await expect(cardsLabel).toHaveText(String(cards));
      else await expect(cardsLabel).toHaveCount(0);
      const metrics = tray.locator('.companion-pet-usage-metric');
      await expect(metrics.locator('small')).toHaveText(windows);
      await expect(metrics.locator('strong')).toHaveText(remaining);
      for (const group of await heading.locator('small').all()) {
        const pair = group.locator(':scope > svg, :scope > span');
        await expect(pair).toHaveCount(2);
        const [icon, text] = await centers(pair);
        expect(Math.abs(icon - text)).toBeLessThan(1);
      }
      if (size === 14) {
        const [title, ...resetItems] = await headingInkCenters(heading);
        for (const item of resetItems) expect(Math.abs(item - title)).toBeLessThan(1);
      }
      const meters = await centers(tray.locator('.companion-pet-usage-meter'));
      expect(Math.max(...meters) - Math.min(...meters)).toBeLessThan(1);
    }
  });
}
