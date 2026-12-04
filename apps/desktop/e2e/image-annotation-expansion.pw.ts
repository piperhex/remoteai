import { expect, test, type Page } from '@playwright/test';
import { verifyMosaicCursor } from '../../../shared/testing/imageEditorMosaicCursor.mts';
import { verifyColorPicker } from '../../../shared/testing/imageEditorColorPicker.mts';

const editor = (page: Page) => page.frameLocator('iframe[title="图片标注"]');
const snapshot = (page: Page) => editor(page).locator('canvas').evaluate((canvas: HTMLCanvasElement) => ({
  width: canvas.width, height: canvas.height, pixels: canvas.toDataURL(),
}));

async function open(page: Page, mode: string, dark = false) {
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  if (mode === 'local') {
    await page.goto('/e2e/image-attachments-harness.html');
    if (dark) await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.getByRole('button', { name: '标注图片 1', exact: true }).click();
  } else {
    await page.goto(`/e2e/image-preview-annotation-harness.html?mode=remote${dark ? '&dark' : ''}`);
    await page.getByRole('button', { name: '放大查看：界面截图', exact: true }).click();
    await page.getByRole('button', { name: '标注', exact: true }).click();
  }
  await expect(editor(page).getByRole('button', { name: '完成', exact: true })).toBeEnabled();
}

async function surroundPhoto(page: Page) {
  const tools = editor(page);
  await tools.getByRole('button', { name: '矩形', exact: true }).click();
  const box = (await tools.locator('canvas').boundingBox())!;
  const initial = await snapshot(page);
  await page.mouse.move(box.x - 20, box.y - 20);
  await page.mouse.down();
  const expanded = (await tools.locator('canvas').boundingBox())!;
  // Expanding on the left/top must not move the underlying image under the active pointer.
  const during = await snapshot(page);
  expect(expanded.x + (during.width - initial.width) * box.width / initial.width).toBeCloseTo(box.x, 0);
  await page.mouse.move(box.x + box.width + 20, box.y + box.height + 20, { steps: 12 });
  await page.mouse.up();
  const marked = await snapshot(page);
  expect(marked.width).toBeGreaterThan(initial.width);
  expect(marked.height).toBeGreaterThan(initial.height);
  const pixels = await tools.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d')!;
    return { corner: [...context.getImageData(0, 0, 1, 1).data],
      margin: [...context.getImageData(10, 10, 1, 1).data] };
  });
  expect(pixels.corner).toEqual([255, 255, 255, 255]);
  expect(pixels.margin).toEqual([255, 255, 255, 255]);
  const photo = await tools.locator('canvas').evaluate((canvas: HTMLCanvasElement, crop) => {
    const copy = document.createElement('canvas'); copy.width = crop.width; copy.height = crop.height;
    copy.getContext('2d')!.drawImage(canvas, -crop.x, -crop.y);
    return copy.toDataURL();
  }, { width: initial.width, height: initial.height,
    x: during.width - initial.width, y: during.height - initial.height });
  expect(photo).toBe(initial.pixels);
  return { initial, marked, offset: { x: during.width - initial.width, y: during.height - initial.height } };
}

for (const mode of ['local', 'remote']) {
  test(`${mode}: color picker selects and applies the exact brush color`, async ({ page }, info) => {
    const dark = mode === 'remote';
    await page.setViewportSize({ width: dark ? 960 : 1400, height: 880 });
    if (dark) await page.addInitScript(() => localStorage.setItem('codex-switch:global-font-size', '20'));
    await open(page, mode, dark);
    await verifyColorPicker(page, info, mode + (dark ? '-dark' : '-light'));
  });
  test(`${mode}: mosaic cursor follows the painted brush at different sizes and zoom levels`, async ({ page }, info) => {
    const dark = mode === 'remote';
    await page.setViewportSize({ width: dark ? 960 : 1440, height: 900 });
    await open(page, mode, dark);
    await verifyMosaicCursor(page, info, `${mode}-${dark ? 'dark' : 'light'}-mosaic`);
  });
  for (const narrow of [false, true]) {
    test(`${mode}: white expansion on all sides, undo, reset and export (${narrow ? 'narrow dark' : 'wide light'})`,
      async ({ page }, info) => {
        await page.setViewportSize({ width: narrow ? 800 : 1440, height: 960 });
        await open(page, mode, narrow);
        const { initial, marked } = await surroundPhoto(page);
        const tools = editor(page);
        await tools.getByRole('button', { name: '撤销', exact: true }).click();
        expect(await snapshot(page)).toEqual(initial);
        await tools.getByRole('button', { name: '重做', exact: true }).click();
        expect(await snapshot(page)).toEqual(marked);
        await tools.getByRole('button', { name: '重置', exact: true }).click();
        expect(await snapshot(page)).toEqual(initial);
        await tools.getByRole('button', { name: '撤销', exact: true }).click();
        expect(await snapshot(page)).toEqual(marked);
        const label = `${mode}-${narrow ? 'narrow-dark' : 'wide-light'}`;
        await page.screenshot({ path: info.outputPath(`${label}-expanded.png`) });
        await tools.getByRole('button', { name: '完成', exact: true }).click();
        const output = page.locator(mode === 'local' ? '[aria-label="图片附件"] img' : '.chat-attachment-preview img');
        await expect(output).toHaveCount(1);
        await expect.poll(() => output.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(marked.width);
        expect(await output.evaluate((image: HTMLImageElement) => image.naturalHeight)).toBe(marked.height);
        await page.screenshot({ path: info.outputPath(`${label}-saved.png`) });
      });
  }
}

test('text keeps its outside anchor, canceled gestures restore bounds, and erasing preserves the original',
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await open(page, 'local');
    const tools = editor(page);
    const initial = await snapshot(page);
    const box = (await tools.locator('canvas').boundingBox())!;
    await tools.getByRole('button', { name: '文字', exact: true }).click();
    await page.mouse.click(box.x + box.width + 10, box.y + box.height - 10);
    await tools.getByRole('textbox', { name: '标注文字' }).fill('图外标注\n第二行说明');
    await tools.getByRole('textbox', { name: '标注文字' }).press('Enter');
    const text = await snapshot(page);
    expect(text.width).toBeGreaterThan(initial.width);
    expect(text.height).toBeGreaterThan(initial.height);
    const original = await tools.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
      const copy = document.createElement('canvas'); copy.width = 800; copy.height = 600;
      copy.getContext('2d')!.drawImage(canvas, 0, 0);
      return copy.toDataURL();
    });
    expect(original).toBe(initial.pixels);
    await page.screenshot({ path: info.outputPath('local-wide-light-outside-text.png') });
    await tools.getByRole('button', { name: '画笔', exact: true }).click();
    const extended = (await tools.locator('canvas').boundingBox())!;
    await page.mouse.move(extended.x - 20, extended.y - 20);
    await page.mouse.down();
    await tools.locator('#stage').dispatchEvent('pointercancel', { pointerId: 1 });
    await page.mouse.up();
    expect(await snapshot(page)).toEqual(text);
    await tools.getByRole('button', { name: '橡皮擦', exact: true }).click();
    await page.mouse.click(extended.x - 20, extended.y - 20);
    expect(await snapshot(page)).toEqual(text);
  });

test('pen, arrow and ellipse cross the image edge without changing pixels when zooming or panning', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page, 'local');
  const tools = editor(page);
  const initial = await snapshot(page);
  for (const tool of ['画笔', '箭头', '圆形']) {
    await tools.getByRole('button', { name: tool, exact: true }).click();
    const box = (await tools.locator('canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width - 30, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 25, box.y + box.height / 2 + 25, { steps: 10 });
    await page.mouse.up();
    const marked = await snapshot(page);
    expect(marked.width).toBeGreaterThan(initial.width);
    await tools.getByRole('button', { name: '放大图片' }).click();
    await tools.getByRole('button', { name: '拖动图片' }).click();
    await tools.locator('#stage').click({ position: { x: 8, y: 8 } });
    expect(await snapshot(page)).toEqual(marked);
    await tools.getByRole('button', { name: '适应画布' }).click();
    await tools.getByRole('button', { name: '撤销', exact: true }).click();
    expect(await snapshot(page)).toEqual(initial);
  }
});

test('mosaic stays aligned with the original after expanding the top and left', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page, 'remote');
  const tools = editor(page);
  const mosaic = async (offset = { x: 0, y: 0 }) => {
    await tools.getByRole('button', { name: '马赛克', exact: true }).click();
    const bounds = (await tools.locator('canvas').boundingBox())!;
    const size = await snapshot(page);
    const scaleX = bounds.width / size.width;
    const y = bounds.y + (offset.y + 200) * bounds.height / size.height;
    await page.mouse.move(bounds.x + (offset.x + 180) * scaleX, y);
    await page.mouse.down();
    await page.mouse.move(bounds.x + (offset.x + 220) * scaleX, y, { steps: 10 });
    await page.mouse.up();
  };
  const original = await snapshot(page);
  await mosaic();
  const expected = await snapshot(page);
  expect(expected.pixels).not.toBe(original.pixels);
  await tools.getByRole('button', { name: '撤销', exact: true }).click();
  const { offset } = await surroundPhoto(page);
  await mosaic(offset);
  const cropped = await tools.locator('canvas').evaluate((canvas: HTMLCanvasElement, origin) => {
    const copy = document.createElement('canvas'); copy.width = 1000; copy.height = 600;
    copy.getContext('2d')!.drawImage(canvas, -origin.x, -origin.y);
    return copy.toDataURL();
  }, offset);
  expect(cropped).toBe(expected.pixels);
});
