import { expect, type Page } from '@playwright/test';
import { expression, expressionMatch, first, frame, selectors, type capture } from './android-display-checks';
import type { Bridge } from './android-display-host';

type Shot = ReturnType<typeof capture>;

async function expectDirection(page: Page, landscape: boolean) {
  const { button, canvas } = selectors(page);
  await expect(button(landscape ? '切换竖屏' : '切换横屏')).toBeEnabled({ timeout: 18_000 });
  await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => [node.width, node.height]),
    { timeout: 12_000 }).toEqual(landscape ? [1280, 720] : [720, 1280]);
  await frame(page);
  const box = (await canvas.boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(landscape ? 16 / 9 : 9 / 16, 2);
}

// Google Calculator has a five-column keypad in landscape. Check the expression above the keypad
// so a tap in the wrong column or a stale portrait transform cannot pass by changing only the host state.
async function checkLandscapeInput(page: Page) {
  const { canvas } = selectors(page);
  const box = (await canvas.boundingBox())!;
  const tap = (x: number, y: number) => canvas.click({ position: { x: x * box.width, y: y * box.height } });
  await expect.poll(async () => (await expression(canvas)).length).toBeGreaterThan(650);
  const reference = new Set(await expression(canvas));
  await tap(.7, .54); // AC
  await expect.poll(async () => (await expression(canvas)).length).toBeLessThan(120);
  await tap(.11, .54); // 7
  await tap(.5, .8); // 3
  await expect.poll(() => expressionMatch(canvas, reference),
    { message: 'Landscape taps must restore 73' }).toBeGreaterThan(.85);
}

export async function checkLandscape(page: Page, bridge: Bridge, shot: Shot) {
  const { button } = selectors(page);
  const [current, other] = (await bridge.state()).sessions;
  expect(current.displayId).not.toBe(other.displayId);
  await button('切换横屏').click();
  await page.mouse.move(0, 0);
  await expectDirection(page, true);
  await checkLandscapeInput(page);
  await page.waitForTimeout(350);
  await shot('landscape');
  const [updated, untouched] = (await bridge.state()).sessions;
  expect(updated).toEqual({ ...current, config: { ...current.config, width: 1280, height: 720 } });
  expect(untouched).toEqual(other);
}

export async function checkReopen(page: Page, bridge: Bridge, shot: Shot) {
  const { button, row, tabs } = selectors(page);
  await button('收藏').click();
  await row(first).getByRole('button').first().click();
  await expectDirection(page, true);
  const [session] = (await bridge.state()).sessions;
  await button('切换竖屏').click();
  await expectDirection(page, false);
  await button('更多操作').click();
  await page.getByRole('menuitem', { name: '显示设置' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '切换横屏' }).click();
  await expect(dialog.getByLabel('宽度', { exact: true })).toHaveValue('1280');
  await expect(dialog.getByLabel('高度', { exact: true })).toHaveValue('720');
  await expect(dialog.getByRole('button', { name: '切换竖屏' })).toBeEnabled();
  await expectDirection(page, false);
  await dialog.locator('.ant-btn-primary').click();
  await expectDirection(page, true);
  expect((await bridge.state()).sessions).toEqual([session]);
  await page.mouse.move(0, 0);
  await shot('reopened');
  await button('关闭' + session.app.name).click();
  await expect(tabs).toHaveCount(0);
}
