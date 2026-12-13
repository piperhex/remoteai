import { expect, type Page } from '@playwright/test';
import { editor, screenshot } from './mind-map-support';

type Point = { x: number; y: number };

export async function positions(page: Page) {
  return editor(page).locator('.me-tpc, .lines > path').evaluateAll(items =>
    items.map(item => {
      const { x, y, width, height } = item.getBoundingClientRect();
      return { x, y, width, height };
    }));
}

export async function expectPan(page: Page, before: Awaited<ReturnType<typeof positions>>, delta: Point) {
  const after = await positions(page);
  expect(after).toHaveLength(before.length);
  after.forEach((rect, i) => {
    expect(rect.x - before[i].x).toBeCloseTo(delta.x, 0);
    expect(rect.y - before[i].y).toBeCloseTo(delta.y, 0);
    expect(rect.width).toBeCloseTo(before[i].width, 1);
    expect(rect.height).toBeCloseTo(before[i].height, 1);
  });
}

export async function rootCenter(page: Page) {
  const root = editor(page).locator('.me-root .me-tpc');
  await expect(root).toBeInViewport();
  const box = (await root.boundingBox())!;
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

export async function dragCenter(page: Page, label: string) {
  const map = editor(page);
  const start = await rootCenter(page);
  const before = await positions(page);
  expect(before).toHaveLength(9);
  const panel = map.locator('#inspector-panel');
  const panelBounds = await panel.boundingBox();
  await screenshot(page, label + '-before');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    await page.mouse.move(start.x + 112, start.y - 64, { steps: 8 });
    await expectPan(page, before, { x: 112, y: -64 });
    await expect(map.locator('.me-root .me-tpc')).toHaveCSS('cursor', 'grabbing');
    await screenshot(page, label + '-moving');
    await page.mouse.move(start.x - 60, start.y + 78, { steps: 10 });
  } finally {
    await page.mouse.up();
  }
  await expectPan(page, before, { x: -60, y: 78 });
  await expect(map.locator('.me-root .me-tpc')).toHaveClass(/selected/);
  await expect(map.locator('.mind-elixir-ghost, .topic-toolbar, #input-box, #menu').filter({ visible: true }))
    .toHaveCount(0);
  expect(await panel.boundingBox()).toEqual(panelBounds);
  await screenshot(page, label + '-after');
}
