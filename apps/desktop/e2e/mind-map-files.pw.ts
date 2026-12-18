import { expect, test, type Locator, type Page } from '@playwright/test';
import { MapCatalog } from './mind-map-catalog';
import { attachImage } from './mind-map-images';
import { cloudStorage, editor, editTitle, enterLibrary, logicSheet, newFile, preferences, pressAndHold,
  screenshot, startDesktop, startWeb, waitForFiles } from './mind-map-support';

type Mode = 'local' | 'remote' | 'web' | 'phone';

async function setup(page: Page, mode: Mode, dark: boolean, catalog: MapCatalog) {
  const size = mode === 'phone' ? 18 : 20;
  await preferences(page, dark ? size : 14, dark);
  const storage = cloudStorage(catalog);
  if (mode === 'remote') await startDesktop(page, storage, () => ({}));
  if (mode === 'web' || mode === 'phone') await startWeb(page, storage);
  return enterLibrary(page, mode);
}

function card(page: Page, name: string) {
  return page.locator('.mind-map-rows [data-file]').filter({ hasText: name })
    .getByRole('button', { name, exact: true });
}

async function back(page: Page) {
  const map = editor(page);
  await expect(map.locator('#back')).toHaveAccessibleName('返回导图列表');
  await map.locator('#back').click();
  await waitForFiles(page);
  await expect(page.locator('.mind-map-heading button').first()).toHaveAccessibleName('返回发现');
}

async function siblingBelow(page: Page, label: string, phone: boolean) {
  const map = editor(page);
  await expect(map.locator('.me-root [data-action=addSibling]')).toHaveCount(0);
  const topics = map.locator('.me-main .me-tpc');
  const first = topics.first();
  await first.click();
  await attachImage(page);
  const plus = first.locator('.quick-add[data-action=addSibling]');
  const side = first.locator('.quick-add[data-action=add]');
  await expect(plus).toBeVisible();
  await expect(plus).toHaveAccessibleName('添加同级主题');
  const box = (await first.boundingBox())!, sibling = (await plus.boundingBox())!, child = (await side.boundingBox())!;
  expect(Math.abs(sibling.x + sibling.width / 2 - box.x - box.width / 2)).toBeLessThan(2);
  expect(sibling.y).toBeGreaterThan(box.y + box.height);
  expect(child.x).toBeGreaterThan(box.x + box.width);
  await expect(map.locator('footer')).toBeHidden();
  await screenshot(page, label + '-image-handle');
  if (phone) await plus.tap();
  else await plus.click();
  await map.locator('#input-box').fill('应用商店');
  await page.keyboard.press('Enter');
  await expect(topics).toHaveCount(5);
  await expect(topics.nth(1)).toHaveClass(/selected/);
  await expect(topics.nth(1).locator('.text')).toHaveText('应用商店');
  await expect(topics.nth(2).locator('.text')).toHaveText('分支主题 2');
  await expect(topics.nth(1).locator('img')).toHaveCount(0);
  await expect(first.locator('img')).toBeVisible();
  await expect(first.locator('.quick-add')).toHaveCount(0);
  await screenshot(page, label + '-after-add');
}

async function fileMenu(page: Page, label: string, target: Locator) {
  const menu = page.locator('.mind-map-menu:visible').getByRole('menuitem');
  await target.click({ button: 'right' });
  await expect(menu).toHaveText(['重命名', '创建副本', '导出为 .rmind', '删除导图']);
  await screenshot(page, label + '-menu');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await pressAndHold(page, target, menu.first());
  await expect(menu).toHaveText(['重命名', '创建副本', '导出为 .rmind', '删除导图']);
}

async function rename(page: Page, label: string) {
  await fileMenu(page, label, card(page, 'RemoteAI-Progress'));
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  await page.getByRole('dialog').locator('input').fill('RemoteAI-Launch');
  await expect(page.getByRole('dialog').locator('.ant-btn-primary')).toBeDisabled();
  await expect(page.getByRole('dialog').locator('[role=alert]')).toContainText('已有同名导图');
  await page.getByRole('dialog').locator('input').fill('迭代进度');
  await page.getByRole('dialog').locator('.ant-btn-primary').click();
  await expect(card(page, '迭代进度')).toBeVisible();
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(2);
}

async function createPair(page: Page, label: string, mode: Mode) {
  const map = editor(page);
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(0);
  await screenshot(page, label + '-empty');
  await page.locator('.mind-map-add').click();
  await page.getByRole('dialog').locator('input').fill('RemoteAI-Launch');
  await screenshot(page, label + '-create');
  await page.getByRole('dialog').locator('.ant-btn-primary').click();
  await logicSheet(page);
  await expect(map.locator('#map-name')).toHaveText('RemoteAI-Launch');
  await expect(map.locator('#map-name')).toBeVisible();
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('逻辑图');
  await expect(map.locator('#sheet-name')).toBeVisible({ visible: mode !== 'phone' && !label.endsWith('-dark') });
  await editTitle(page, '发布计划');
  await siblingBelow(page, label, mode === 'phone');
  if (mode !== 'local') await expect(map.locator('#status')).toHaveText('已同步');
  await back(page);
  await expect(card(page, 'RemoteAI-Launch').locator('img')).toBeVisible();
  await newFile(page, 'RemoteAI-Progress');
  await expect(map.locator('#undo')).toBeDisabled();
  await expect(map.locator('.me-tpc')).toHaveCount(1);
  await map.locator('#templates [data-layout=both]').click();
  await editTitle(page, '进度跟踪');
  await back(page);
  await expect(page.locator('.mind-map-rows .map-cover img')).toHaveCount(2);
  await screenshot(page, label + '-files');
}

async function relaunch(page: Page, label: string, mode: Mode) {
  const map = editor(page);
  await card(page, 'RemoteAI-Launch').click();
  await expect(map.locator('#sheets button')).toHaveCount(2);
  await expect(map.locator('.me-root .text')).toHaveText('发布计划');
  await expect(map.locator('.me-main .me-tpc .text').nth(1)).toHaveText('应用商店');
  await expect(map.locator('.me-tpc img')).toBeVisible();
  await expect(map.locator('#undo')).toBeDisabled();
  // End the app session directly from an open editor, without using its Back button.
  await enterLibrary(page, mode);
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(2);
  await expect(page.locator('.mind-map-rows .map-cover img')).toHaveCount(2);
  await screenshot(page, label + '-restarted');
  await card(page, '迭代进度').click();
  await expect(map.locator('#sheets button')).toHaveCount(1);
  await expect(map.locator('.me-root .text')).toHaveText('进度跟踪');
  await expect(map.locator('.me-tpc img')).toHaveCount(0);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) {
    const label = mode + (dark ? '-dark' : '-light');
    const viewport = mode === 'phone' ? { width: 393, height: 810 }
      : dark ? { width: 1000, height: 780 } : { width: 1440, height: 940 };
    test.describe(label, () => {
      test.use({ viewport, hasTouch: true, isMobile: mode === 'phone' });
      test('adds a sibling under a picture, keeps files separate and restarts on the list', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const cloud = new MapCatalog();
        await setup(page, mode, dark, cloud);
        await createPair(page, label, mode);
        await rename(page, label);
        await relaunch(page, label, mode);
        expect(errors).toEqual([]);
        if (mode === 'local') return;
        expect(cloud.files.size).toBe(2);
        expect([...cloud.files.values()].map(file => file.name)).toEqual(['RemoteAI-Launch', '迭代进度']);
      });
    });
  }
}

test('an independent duplicate can be renamed, edited and deleted without touching the original', async ({ page }) => {
  const cloud = new MapCatalog();
  const map = await setup(page, 'web', false, cloud);
  await newFile(page, '计划');
  await editTitle(page, '原始内容');
  await back(page);
  await card(page, '计划').hover();
  await expect(page.locator('.map-options')).toHaveCSS('pointer-events', 'auto');
  await page.locator('.map-options').click();
  await page.getByRole('menuitem', { name: '创建副本', exact: true }).click();
  await expect(page.getByRole('dialog').locator('input')).toHaveValue('计划 2');
  await page.getByRole('dialog').locator('.ant-btn-primary').click();
  await expect(map.locator('.me-root .text')).toHaveText('原始内容');
  await editTitle(page, '修改副本');
  await back(page);
  await card(page, '计划 2').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除导图', exact: true }).click();
  await screenshot(page, 'web-delete');
  await page.getByRole('dialog').locator('.ant-modal-footer button:not(.ant-btn-primary)').click();
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(2);
  await card(page, '计划 2').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除导图', exact: true }).click();
  await page.getByRole('dialog').locator('.ant-btn-dangerous').click();
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(1);
  await expect.poll(() => cloud.list().files.length).toBe(1);
  await enterLibrary(page, 'web');
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(1);
  await card(page, '计划').click();
  await expect(map.locator('.me-root .text')).toHaveText('原始内容');
});
