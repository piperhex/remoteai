import { expect, test, type Page } from '@playwright/test';
import { Directory } from './replica-support';
import { back, capture, create, editor, elements, ready, records, rows, start, sync, visit } from './boards-support';

test.use({ hasTouch: true });

async function drag(page: Page, tool: string, x: number, y: number, dx: number, dy: number, color?: string) {
  const frame = editor(page);
  const box = (await frame.locator('canvas.interactive').boundingBox())!;
  await frame.locator('label:has([data-testid="toolbar-' + tool + '"])').first().click();
  if (color) await frame.getByTestId('color-top-pick-' + color).click();
  await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.down();
  await page.mouse.move(box.x + x + dx, box.y + y + dy, { steps: 8 });
  await page.mouse.up();
}

async function card(page: Page, x: number, text: string, color: string) {
  const frame = editor(page);
  await drag(page, 'rectangle', x, 300, 190, 130, color);
  await frame.locator('canvas.interactive').dblclick({ position: { x: x + 95, y: 365 } });
  const input = frame.locator('textarea.excalidraw-wysiwyg');
  await expect(input).toBeVisible();
  await page.keyboard.insertText(text);
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
}

test('linked shapes and Chinese labels survive reopening without creating a new revision', async ({ page }) => {
  const cloud = new Directory();
  await start(page, { mode: 'local', cloud });
  await visit(page, 'local');
  const requests: string[] = [];
  page.on('request', request => {
    if (request.frame().url() === 'about:srcdoc' && /^https?:/.test(request.url())) requests.push(request.url());
  });
  await create(page);
  await card(page, 244, '09:00\n林间集合', '#b2f2bb');
  await card(page, 524, '12:00\n湖边野餐', '#a5d8ff');
  await card(page, 804, '17:30\n山顶看日落', '#ffec99');
  for (const x of [442, 722]) await drag(page, 'arrow', x, 365, 72, 0);
  await editor(page).locator('canvas.interactive').click({ position: { x: 660, y: 560 } });
  await expect.poll(() => elements(page)).toHaveLength(8);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  const original = (await records(page))[0].copy!;
  expect(original.scene).toContain('山顶看日落');
  expect(JSON.stringify(cloud.puts)).not.toMatch(/日落|野餐|林间/);
  await back(page);
  await rows(page).first().click();
  await ready(page);
  await sync(page);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  const copy = (await records(page))[0].copy!;
  expect(copy).toEqual(original);
  expect(requests.filter(url => !url.includes('/assets/boards/'))).toEqual([]);
  await capture(page, 'local-light-plan');
});

test('a touch hold opens the same canvas actions as a secondary click', async ({ page }) => {
  await start(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await create(page);
  const canvas = editor(page).locator('canvas.interactive');
  const box = (await canvas.boundingBox())!;
  const menu = editor(page).locator('.context-menu');
  const actions = () => menu.locator('.context-menu-item').evaluateAll(items =>
    items.map(item => item.getAttribute('data-testid')));
  await canvas.click({ button: 'right' });
  await expect(menu).toBeVisible();
  const mouse = await actions();
  expect(mouse.length).toBeGreaterThan(1);
  await capture(page, 'web-light-canvas-mouse');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    ] });
    await expect(menu).toBeVisible();
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await actions()).toEqual(mouse);
    await capture(page, 'web-light-canvas-touch');
  } finally { await session.detach(); }
});
