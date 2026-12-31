import { expect, test, type Page } from '@playwright/test';
import { back, capture, drag, edit, formula, frame, ready, row, select, start, visit } from './workbooks-support';

const lines = ['选题', '初稿', '校对'];
const heading = (page: Page) => frame(page).locator('.xg-hdr-row .xg-hd[data-index="1"]:visible').first();

async function divider(page: Page) {
  const box = (await heading(page).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height - 2 };
}

async function enterLines(page: Page) {
  await edit(page, 'A1', '项目');
  await edit(page, 'B1', '工作安排');
  await edit(page, 'A2', '周报');
  await edit(page, 'A3', '月报');
  await edit(page, 'B3', '汇总');
  await select(page, 'B2');
  const field = formula(page);
  await field.click();
  for (const [index, text] of lines.entries()) {
    if (index) await field.press('Alt+Enter');
    await page.keyboard.insertText(text);
  }
  await expect(field).toHaveValue(lines.join('\n'));
  await field.press('Enter');
}

async function checkVisible(page: Page, height: number) {
  await expect(heading(page)).toHaveCSS('height', height + 'px');
  const text = frame(page).locator('.xg-tx:visible').filter({ hasText: lines[0] });
  await expect(text).toHaveText(lines.join('\n'));
  expect(await text.evaluate(node => {
    const content = node.getBoundingClientRect();
    const box = node.parentElement!.getBoundingClientRect();
    return content.top >= box.top && content.bottom <= box.bottom;
  })).toBe(true);
}

// Use the same view and hit test as the phone app. The point just below the three
// lines belongs to row 3 normally and to row 2 after dragging its boundary down.
async function checkPhoneRow(page: Page, auto: number, expected: string) {
  const editor = frame(page);
  const collapse = editor.locator('.xve-ribbon button.collapse');
  if (await collapse.getAttribute('aria-pressed') === 'false') await collapse.tap();
  await expect(collapse).toHaveAttribute('aria-pressed', 'true');
  const column = (await editor.locator('.xg-hdr-col .xg-hd[data-index="2"]:visible').first().boundingBox())!;
  const box = (await heading(page).boundingBox())!;
  await page.touchscreen.tap(column.x + column.width / 2, box.y + auto + 10);
  await expect(editor.locator('.xfb-name')).toHaveValue(expected);
}

async function fit(page: Page, touch: boolean) {
  const { x, y } = await divider(page);
  if (touch) {
    // Include the part of the touch grip outside the narrower mouse hit area.
    await page.touchscreen.tap(x, y - 2);
    await page.touchscreen.tap(x, y - 2);
  } else await page.mouse.dblclick(x, y);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  const touch = mode === 'phone';
  test.describe(mode, () => {
    test.use({ hasTouch: touch, isMobile: touch });
    for (const dark of [false, true]) {
      const label = mode + (dark ? '-dark-19' : '-light-14');
      test('fits multiline cells and remembers dragged heights ' + label, async ({ page }) => {
        await start(page, mode, { dark, size: dark ? 19 : 14 });
        if (dark && !touch) await page.setViewportSize({ width: 1080, height: 760 });
        await visit(page, mode);
        await page.locator('.workbook-add').click();
        await ready(page, '工作簿1');
        const single = (await heading(page).boundingBox())!.height;
        const auto = single * lines.length;
        await enterLines(page);
        await checkVisible(page, auto);
        if (touch) await checkPhoneRow(page, auto, 'C3');
        await capture(page, label + '-row-auto');
        const from = await divider(page);
        const extra = 2 * single;
        await drag(page, from, { x: from.x, y: from.y + extra }, touch);
        await checkVisible(page, auto + extra);
        await back(page);
        await row(page).first().click();
        await ready(page, '工作簿1');
        await checkVisible(page, auto + extra);
        if (touch) await checkPhoneRow(page, auto, 'C2');
        await capture(page, label + '-row-fixed-reopened');
        await fit(page, touch);
        await checkVisible(page, auto);
        if (touch) await checkPhoneRow(page, auto, 'C3');
        await capture(page, label + '-row-fit');
        await edit(page, 'B2', '选题');
        await expect(heading(page)).toHaveCSS('height', single + 'px');
      });
    }
  });
}
