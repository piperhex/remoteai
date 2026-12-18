import { expect, test, type Browser, type Page } from '@playwright/test';
import type { LibraryTree } from '../../../shared/library/tree';
import { editTitle, editor, waitForFiles } from './mind-map-support';
import { child, createAccount, other, setup, tools, top, visit, type Kind, type LibraryAccount }
  from './library-support';
import * as boards from './boards-support';
import * as books from './workbooks-support';
import { action, button, capture, compareMenus, dialog, drag, folder, node, row, submit } from './library-gestures';

const topic = '准备事项';

async function createFile(page: Page, kind: Kind) {
  const { create, name } = tools[kind];
  await action(page, child, create);
  if (kind === 'boards') {
    await boards.title(page).fill(name);
    await boards.ready(page);
    await boards.draw(page);
    await expect.poll(() => boards.elements(page, name)).toEqual(['rectangle']);
  } else if (kind === 'workbooks') {
    await books.ready(page, name);
    await books.edit(page, 'A1', topic);
  } else {
    await submit(page, name);
    await expect(editor(page).locator('#sheets button').first()).toBeAttached();
    await editTitle(page, topic);
  }
}

async function checkContent(page: Page, kind: Kind) {
  const { name } = tools[kind];
  if (kind === 'boards') {
    await boards.ready(page);
    await expect(boards.title(page)).toHaveValue(name);
    await expect.poll(() => boards.elements(page, name)).toEqual(['rectangle']);
  } else if (kind === 'workbooks') {
    await books.ready(page, name);
    await books.select(page, 'A1');
    await expect(books.formula(page)).toHaveValue(topic);
  } else await expect(editor(page).locator('.me-root .text')).toHaveText(topic);
}

async function back(page: Page, kind: Kind) {
  if (kind === 'boards') await boards.back(page);
  if (kind === 'workbooks') await books.back(page);
  if (kind === 'mind-map') { await editor(page).locator('#back').click(); await waitForFiles(page); }
  await expect(page.locator('.notes-library')).toBeVisible();
}

async function checkMove(page: Page, kind: Kind, phone: boolean, label: string) {
  const { name } = tools[kind];
  await node(page, name).locator('.notes-grip').click();
  await expect(dialog(page).getByRole('button', { name: child })).toHaveCount(0);
  await capture(page, label + '-file-move');
  await dialog(page).locator('.ant-modal-footer button:not(.ant-btn-primary)').click();
  await expect(dialog(page)).toBeHidden();
  await drag(page, top, child, { phone, blocked: true });
  await drag(page, name, '', { phone });
  await drag(page, name, child, { phone, capture: label + '-drag' });
  await row(page, other).click();
  await drag(page, top, other, { phone, expand: true, capture: label + '-folder-drag' });
  await expect(node(page, name)).toHaveAttribute('aria-level', '4');
  await node(page, top).locator('.notes-grip').click();
  await expect(dialog(page).getByRole('button', { name: child })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: '根目录' }).click();
  await capture(page, label + '-move');
  await dialog(page).locator('.ant-btn-primary').click();
  await expect(node(page, name)).toHaveAttribute('aria-level', '3');
  await button(page, '收起全部').click();
  await expect(node(page, name)).toHaveCount(0);
  await page.getByRole('searchbox').fill(name);
  await expect(node(page, name)).toHaveAttribute('aria-level', '3');
  await expect(node(page, other)).toHaveCount(0);
  await capture(page, label + '-search');
  await page.getByRole('searchbox').clear();
  await expect(node(page, name)).toHaveCount(0);
  await button(page, '展开全部').click();
}

async function moveFromPhone(browser: Browser, desktop: Page, kind: Kind, account: LibraryAccount) {
  const phone = await browser.newPage({ viewport: { width: 393, height: 820 }, isMobile: true, hasTouch: true,
    locale: 'zh-CN' });
  try {
    const tree = await setup(phone, kind, { mode: 'phone', dark: true, account });
    await visit(phone, kind, 'phone');
    await button(phone, '展开全部').click();
    const { name } = tools[kind];
    await expect(node(phone, name)).toHaveAttribute('aria-level', '3');
    await drag(phone, top, other, { phone: true });
    await expect(node(phone, name)).toHaveAttribute('aria-level', '4');
    await expect.poll(() => {
      const folders = tree().folders;
      const target = folders.find(row => row.title === other);
      return !!target && folders.find(row => row.title === top)?.parentId === target.id;
    }).toBe(true);
    await capture(phone, kind + '-phone-dark-18-synced');
    await desktop.locator('.notes-heading').getByRole('button', { name: /^(同步|刷新).*列表$/ }).click();
    await expect(node(desktop, name)).toHaveAttribute('aria-level', '4');
    await drag(desktop, top, '', { phone: false });
    await expect.poll(() => stored(tree())).toBe(true);
  } finally { await phone.close(); }
}

async function removeBranch(page: Page, name: string, label: string) {
  await action(page, top, '删除');
  await expect(dialog(page)).toContainText('所有子文件夹和文件');
  const cancel = dialog(page).locator('.ant-modal-footer button:not(.ant-btn-primary)');
  await cancel.click({ trial: true });
  await capture(page, label + '-confirm');
  await cancel.click();
  await expect(dialog(page)).toBeHidden();
  await expect(node(page, name)).toBeVisible();
  await action(page, top, '删除');
  await dialog(page).locator('.ant-btn-primary').click();
  await expect(node(page, name)).toHaveCount(0);
  await expect(page.getByRole('treeitem')).toHaveCount(1);
  await expect(node(page, other)).toBeVisible();
}

function stored(tree: LibraryTree) {
  const parent = tree.folders.find(row => row.title === top);
  const target = tree.folders.find(row => row.title === child);
  return parent?.parentId === '' && !!target && target.parentId === parent.id &&
    tree.placements.length === 1 && tree.placements[0].parentId === target.id;
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  const phone = mode === 'phone';
  test.describe(mode, () => {
    test.use({ hasTouch: true, isMobile: phone });
    for (const kind of ['boards', 'workbooks', 'mind-map'] as const) {
      test(kind + ' nests folders and moves a saved file without disturbing its editor', async ({ page, browser }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const dark = mode === 'remote';
        const label = kind + '-' + mode + (dark ? '-dark-18' : '-light-14');
        const { name } = tools[kind];
        const desktop = dark ? { width: 1050, height: 810 } : { width: 1440, height: 940 };
        await page.setViewportSize(phone ? { width: 393, height: 820 } : desktop);
        const account = createAccount();
        const tree = await setup(page, kind, { mode, dark, account });
        await visit(page, kind, mode);
        await folder(page, top);
        await folder(page, child, top);
        await folder(page, other);
        await compareMenus(page, child, label + '-folder');
        await createFile(page, kind);
        await capture(page, label + '-editor');
        if (phone) await back(page, kind);
        await expect(node(page, name)).toHaveAttribute('aria-level', '3');
        await capture(page, label + '-tree');
        await compareMenus(page, name, label + '-file');
        await checkMove(page, kind, phone, label);
        await expect.poll(() => stored(tree())).toBe(true);
        if (mode === 'web') await moveFromPhone(browser, page, kind, account);
        if (!phone) {
          await checkContent(page, kind);
          await back(page, kind);
        }
        await visit(page, kind, mode);
        await expect(node(page, name)).toHaveAttribute('aria-level', '3');
        await row(page, name).click();
        await checkContent(page, kind);
        if (phone) await back(page, kind);
        await removeBranch(page, name, label);
        await expect.poll(() => tree().folders.map(item => item.title)).toEqual([other]);
        expect(tree().placements).toEqual([]);
        expect(errors).toEqual([]);
      });
    }
  });
}
