import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { editor, enter, preferences, screenshot, verifyDirection } from './mind-map-support';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
}) });

test.beforeEach(async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enter(page, 'local');
  await map.locator('#templates [data-layout=right]').click();
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(4);
});

async function drag(page: Page, from: Locator, to: { x: number; y: number }) {
  await from.hover({ trial: true });
  const box = (await from.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

async function insert(page: Page, action: string) {
  await editor(page).locator('#insert').click();
  await editor(page).locator('#menu [data-action=' + action + ']').click();
}

async function input(page: Page, value: string) {
  const box = editor(page).locator('#input-box');
  await box.fill(value);
  await box.press('Enter');
}

async function setLabel(page: Page, text: string) {
  const modal = editor(page).locator('#modal');
  await modal.locator('input[name=label]').fill(text);
  await modal.locator('.primary').click();
}

test('creates, edits, navigates and reparents branches using shortcuts and the pointer', async ({ page }) => {
  const map = editor(page);
  const topics = map.locator('.me-tpc');
  const first = map.locator('.rhs .me-tpc').first();
  await first.click();
  await page.keyboard.press('Tab');
  await input(page, '确定目标');
  await page.keyboard.press('Enter');
  await input(page, '规划排期');
  await page.keyboard.press('Control+Enter');
  await input(page, '评审');
  await expect(topics).toHaveCount(8);
  await page.keyboard.press('Control+Delete');
  await expect(topics).toHaveCount(7);
  await expect(map.getByText('规划排期')).toBeVisible();
  await page.keyboard.press('Control+/');
  await expect(topics).toHaveCount(5);
  await page.keyboard.press('Control+/');
  await expect(topics).toHaveCount(7);
  await page.keyboard.press('Control+r');
  await expect(map.locator('.me-root .me-tpc')).toHaveClass(/selected/);
  await page.keyboard.press('ArrowRight');
  await expect(first).toHaveClass(/selected/);
  await page.keyboard.press('Control+2');
  await expect(first.locator('.icons')).toContainText('2!');
  await first.locator('.resize-topic.right').hover({ trial: true });
  const before = (await first.boundingBox())!;
  await drag(page, first.locator('.resize-topic.right'), { x: before.x + before.width + 65, y: before.y + 18 });
  expect((await first.boundingBox())!.width).toBeGreaterThan(before.width + 48);
  const viewport = (await map.locator('#canvas').boundingBox())!;
  await drag(page, first, { x: viewport.x + 100, y: viewport.y + 136 });
  const floating = map.locator('.floating > .me-parent > .me-tpc');
  await expect(floating).toHaveCount(1);
  await screenshot(page, 'local-detached');
  await floating.dragTo(map.locator('.me-tpc').filter({ hasText: '分支主题 2' }));
  await expect(floating).toHaveCount(0);
  await expect(map.locator('.me-children').first()).toContainText('确定目标');
  await page.keyboard.press('Control+0');
  await screenshot(page, 'local-reparented');
});

async function checkRelationshipPath(page: Page) {
  const avoidsSiblings = await editor(page).locator('g[data-linkid] path').first().evaluate((path: SVGPathElement) => {
    const topics = [...document.querySelectorAll('.rhs .me-tpc')].slice(1, 3);
    const boxes = topics.map(topic => topic.getBoundingClientRect());
    const length = path.getTotalLength(), matrix = path.getScreenCTM()!;
    for (let i = 1; i < length; i += 2) {
      const { x, y } = path.getPointAtLength(i).matrixTransform(matrix);
      if (boxes.some(box => x > box.left && x < box.right && y > box.top && y < box.bottom)) return false;
    }
    return true;
  });
  expect(avoidsSiblings).toBe(true);
}

test('adjusts summary range, creates summary children and edits relationship styles', async ({ page }) => {
  const map = editor(page), branches = map.locator('.rhs .me-tpc');
  await branches.nth(0).click();
  await branches.nth(1).click({ modifiers: ['Control'] });
  await page.keyboard.press('Control+Shift+s');
  await setLabel(page, '准备工作');
  const summary = map.locator('.svg-label[data-type=summary]');
  await summary.click();
  const handle = map.locator('.range-handle').last();
  const start = (await handle.boundingBox())!, end = (await branches.nth(2).boundingBox())!;
  await drag(page, handle, { x: start.x + 6, y: end.y + 10 });
  expect((await handle.boundingBox())!.y).toBeGreaterThan(start.y + 48);
  await map.locator('#properties select[name=stroke]').selectOption('dashed');
  await map.locator('#properties [data-action=add]').click();
  await input(page, '验收');
  await expect(map.locator('.summary-child')).toHaveText('验收');
  await screenshot(page, 'local-summary');
  await branches.first().click();
  await map.locator('#relation').click();
  await branches.nth(3).click();
  await setLabel(page, '复核');
  const link = map.locator('.svg-label[data-type=arrow]');
  await checkRelationshipPath(page);
  await link.click();
  await map.locator('#properties input[name=bothWays]').check();
  await expect(map.locator('#properties input[name=bothWays]')).toBeChecked();
  await link.click({ button: 'right' });
  await setLabel(page, '复核后发布');
  await expect(link).toHaveText('复核后发布');
  await branches.nth(3).click();
  await page.keyboard.press('Control+Shift+b');
  await setLabel(page, '里程碑');
  await expect(map.locator('.map-region.boundary')).toHaveCount(1);
  await screenshot(page, 'local-relation');
  await enter(page, 'local');
  await expect(map.locator('.summary-child')).toHaveText('验收');
  await expect(summary).toHaveText('准备工作');
  await expect(link).toHaveText('复核后发布');
  await link.click();
  await page.keyboard.press('Delete');
  await expect(link).toHaveCount(0);
  await map.locator('#undo').click();
  await expect(link).toHaveCount(1);
});

test('renders equations, illustrations, annotations, timeline and pitch views offline', async ({ page }) => {
  const map = editor(page), modal = map.locator('#modal');
  await map.locator('.rhs .me-tpc').first().click();
  await insert(page, 'equation');
  await modal.locator('textarea').fill('E = mc^2');
  await expect(modal.locator('math')).toBeVisible();
  await modal.locator('.primary').click();
  await insert(page, 'illustration');
  await modal.locator('[data-action=mountain]').click();
  await insert(page, 'labels');
  await modal.locator('input').fill('研究，评审');
  await modal.locator('.primary').click();
  await expect(map.locator('.me-tpc .tags span')).toHaveCount(2);
  await expect(map.locator('.me-tpc math')).toBeVisible();
  await map.locator('#task').click();
  await modal.locator('[name=start]').fill('2026-12-01');
  await modal.locator('[name=due]').fill('2026-11-30');
  await modal.locator('.primary').click();
  await expect(modal.getByRole('alert')).toContainText('截止日期');
  await modal.locator('[name=due]').fill('2026-12-10');
  await modal.locator('[name=progress]').fill('45');
  await modal.locator('.primary').click();
  await map.locator('#fit').click();
  await screenshot(page, 'local-rich');
  await map.locator('#gantt').click();
  await expect(map.locator('.task-row')).toContainText('45%');
  await screenshot(page, 'local-timeline');
  await modal.locator('[data-action=close]').click();
  await map.locator('.me-root .me-tpc').click();
  await map.locator('#tabs [data-action=pitch]').click();
  await map.locator('select[name=pitch]').selectOption('step');
  await screenshot(page, 'local-pitch-preview');
  await map.locator('#play').click();
  const items = map.locator('#stage li');
  await expect(items).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(items).toHaveCount(2);
  await screenshot(page, 'local-pitch');
  await page.keyboard.press('Escape');
  await map.locator('#zen').click();
  await expect(map.locator('header')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(map.locator('header')).toBeVisible();
});

test('uses host file pickers and a simulated microphone, then undoes the attached recording', async ({ page }) => {
  const map = editor(page);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), insert(page, 'photo')]);
  expect(await picker.element().getAttribute('accept')).toBe('image/*');
  await picker.setFiles({ name: 'diagram.png', mimeType: 'image/png',
    buffer: readFileSync(new URL('../src-tauri/icons/32x32.png', import.meta.url)) });
  await expect(map.locator('.me-root .me-tpc > img')).toHaveAttribute('src', /^blob:/);
  await expect(map.locator('footer')).toBeHidden();
  await insert(page, 'audio');
  await map.locator('#modal [data-action=record]').click();
  await expect(map.locator('#modal [role=status]')).toContainText('0:01');
  await map.locator('#modal [data-action=stop]').click();
  await expect(map.locator('footer .file')).toHaveCount(1);
  await expect(map.locator('footer')).not.toContainText('diagram.png');
  await screenshot(page, 'local-attachments');
  await map.locator('#undo').click();
  await expect(map.locator('footer')).toBeHidden();
  await expect(map.locator('.me-root .me-tpc > img')).toHaveCount(1);
  await map.locator('#undo').click();
  await expect(map.locator('.me-root .me-tpc > img')).toHaveCount(0);
});

test('changes layouts, links sheets and searches the outline without changing a different sheet', async ({ page }) => {
  const map = editor(page);
  await map.locator('[name=direction]').selectOption('left');
  await verifyDirection(page, true);
  await map.locator('[name=structure]').selectOption('down');
  const root = (await map.locator('.me-root .me-tpc').boundingBox())!;
  expect((await map.locator('.me-main .me-tpc').first().boundingBox())!.y).toBeGreaterThan(root.y);
  await screenshot(page, 'local-organizational');
  await map.locator('[name=structure]').selectOption('logic');
  await map.locator('[data-action=newSheet]').click();
  await map.locator('#menu [data-action=both]').click();
  await expect(map.locator('.lhs .me-tpc')).toHaveCount(2);
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(2);
  await insert(page, 'linkSheet');
  await map.locator('#modal [data-action=linkSheet]').click();
  await screenshot(page, 'local-balanced');
  await map.locator('.topic-link').click();
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('逻辑图');
  await page.keyboard.press('Control+f');
  await map.locator('#find').fill('分支主题');
  await map.locator('[data-action=replaceAll]').click();
  await map.locator('#modal input').fill('阶段');
  await map.locator('#modal .primary').click();
  await expect(map.locator('.outline-entry')).toHaveCount(5);
  await expect(map.locator('.me-main .text').first()).toHaveText('阶段 1');
  await screenshot(page, 'local-outline');
});

test('restores each sheet’s zoom and selection and allows renaming a different tab in place', async ({ page }) => {
  const map = editor(page);
  await map.locator('.rhs .me-tpc').nth(2).click();
  await map.locator('#zoomIn').click();
  const zoom = await map.locator('#zoom').innerText();
  const before = (await map.locator('.me-tpc.selected').boundingBox())!;
  await map.locator('[data-action=newSheet]').click();
  await map.locator('#menu [data-action=down]').click();
  await expect(map.locator('#sheets button')).toHaveCount(2);
  const first = map.locator('#sheets button').first();
  await first.dblclick();
  await map.locator('#modal input').fill('研发计划');
  await map.locator('#modal .primary').click();
  await expect(map.locator('#zoom')).toHaveText(zoom);
  await expect(map.locator('.me-tpc.selected')).toHaveText('分支主题 3');
  const after = (await map.locator('.me-tpc.selected').boundingBox())!;
  expect(Math.abs(after.x - before.x)).toBeLessThan(2);
  expect(Math.abs(after.y - before.y)).toBeLessThan(2);
  await expect(first).toHaveText('研发计划');
  await first.dragTo(map.locator('#sheets button').last());
  await expect(map.locator('#sheets button').last()).toHaveText('研发计划');
  await screenshot(page, 'local-sheet-view');
});

test('pastes an image and drops another onto a specific branch', async ({ page }) => {
  const map = editor(page);
  const data = readFileSync(new URL('../src-tauri/icons/32x32.png', import.meta.url)).toString('base64');
  const branches = map.locator('.rhs .me-tpc');
  await branches.first().click();
  for (const [index, type] of ['paste', 'drop'].entries()) {
    await branches.nth(index).evaluate((topic, { data, type }) => {
      const transfer = new DataTransfer();
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes], 'sample.png', { type: 'image/png' }));
      const event = type === 'paste'
        ? new ClipboardEvent(type, { clipboardData: transfer, bubbles: true, cancelable: true })
        : new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true });
      topic.dispatchEvent(event);
    }, { data, type });
    await expect(branches.nth(index).locator('img')).toHaveAttribute('src', /^blob:/);
  }
  await expect(map.locator('footer')).toBeHidden();
  await screenshot(page, 'local-image-drop');
  await map.locator('#undo').click();
  await expect(branches.nth(1).locator('img')).toHaveCount(0);
  await expect(branches.first().locator('img')).toHaveCount(1);
});
