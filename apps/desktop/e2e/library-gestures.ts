import { expect, type Locator, type Page } from '@playwright/test';
import { pressAndHold } from './mind-map-support';

export const node = (page: Page, name: string) => page.getByRole('treeitem', { name, exact: true });
export const row = (page: Page, name: string) => node(page, name).locator('.notes-row');
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const menu = (page: Page) => page.locator('.notes-file-menu:visible');
export const dialog = (page: Page) => page.getByRole('dialog');

export async function capture(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  if (name.endsWith('-move') || name.endsWith('-confirm')) {
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).not.toHaveClass(/ant-zoom-/);
    await expect(dialog(page)).toHaveCSS('opacity', '1');
    await expect(dialog(page)).toBeInViewport({ ratio: .99 });
  }
  const output = process.env.LIBRARY_SCREENSHOTS || '../../.codex-tmp/discovery-folders/evidence';
  await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled' });
}

export async function action(page: Page, title: string, choice: string) {
  await row(page, title).click({ button: 'right' });
  await menu(page).getByRole('menuitem', { name: choice, exact: true }).click();
}

export async function submit(page: Page, value: string) {
  const field = dialog(page).getByRole('textbox');
  await expect(field).toBeFocused();
  await field.fill(value);
  await field.press('Enter');
  await expect(dialog(page)).toBeHidden();
}

export async function folder(page: Page, name: string, parent?: string) {
  if (parent) await action(page, parent, '新建文件夹');
  else await button(page, '新建文件夹').click();
  await submit(page, name);
  await expect(node(page, name)).toBeVisible();
}

export async function compareMenus(page: Page, title: string, label: string) {
  const target = row(page, title);
  const items = menu(page).getByRole('menuitem');
  await target.click({ button: 'right' });
  await items.first().click({ trial: true });
  const choices = await items.allTextContents();
  expect(choices).toContain('重命名');
  await capture(page, label + '-mouse');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await pressAndHold(page, target, items.first());
  await expect(items).toHaveText(choices);
  await capture(page, label + '-touch');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
}

async function center(target: Locator) {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function beginTouch(page: Page, handle: Locator, target: Locator) {
  const session = await page.context().newCDPSession(page);
  const start = await center(handle);
  const end = await center(target);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  for (const f of [.15, .45, .8, 1]) {
    const point = { x: start.x + (end.x - start.x) * f, y: start.y + (end.y - start.y) * f };
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
  }
  return async () => {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  };
}

async function beginMouse(page: Page, source: Locator, target: Locator) {
  await source.hover();
  const { x, y } = await center(target);
  // Measure before pressing so a slow layout cannot turn a short drag into a long press.
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 2 });
  return () => page.mouse.up();
}

export async function drag(page: Page, title: string, to: string, options: {
  phone: boolean; capture?: string; blocked?: boolean; expand?: boolean;
}) {
  const target = to ? node(page, to) : page.locator('.notes-root');
  const source = node(page, title);
  await source.scrollIntoViewIfNeeded();
  const depth = await source.getAttribute('aria-level');
  const end = options.phone ? await beginTouch(page, source.locator('.notes-grip'), target)
    : await beginMouse(page, row(page, title), target);
  try {
    await expect(page.locator('.notes-drag-preview')).toBeVisible();
    if (options.blocked) await expect(target).not.toHaveAttribute('data-chat-drop-active', 'true');
    else await expect(target).toHaveAttribute('data-chat-drop-active', 'true');
    if (options.expand) await expect(target).toHaveAttribute('aria-expanded', 'true');
    await expect(menu(page)).toBeHidden();
    if (options.capture) await capture(page, options.capture);
  } finally { await end(); }
  const level = to ? Number(await target.getAttribute('aria-level')) + 1 : 1;
  await expect(source).toHaveAttribute('aria-level', options.blocked ? depth! : String(level));
  await expect(page.locator('.notes-drag-preview')).toHaveCount(0);
}
