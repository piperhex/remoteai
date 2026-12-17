import { expect, test, type Page } from '@playwright/test';
import { enterDiscovery } from './mind-map-support';
import {
  back, body, capture, create, Directory, entry, expectNoteInsets, frame, rows, startNotes, sync, visit,
} from './notes-support';

test.use({ hasTouch: true });

async function swipeUp(page: Page, x: number, from: number, to: number, count: number) {
  const session = await page.context().newCDPSession(page);
  try {
    for (let pass = 0; pass < count; pass++) {
      const point = (y: number) => [{ x, y }];
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from) });
      for (let y = from - 20; y >= to; y -= 20) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(y) });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
  } finally { await session.detach(); }
}

async function scrollToLast(page: Page, phone: boolean) {
  const list = page.locator('.notes-rows');
  const metrics = await list.evaluate(node => ({
    gap: node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right,
    thumb: getComputedStyle(node, '::-webkit-scrollbar').width, fits: node.scrollHeight <= node.clientHeight,
  }));
  expect(metrics.gap).toBeLessThanOrEqual(1);
  expect(metrics.thumb).toBe('8px');
  expect(metrics.fits).toBe(false);
  if (phone) await swipeUp(page, 195, 540, 180, 5);
  else {
    await list.hover();
    await page.mouse.wheel(0, 6000);
  }
  await expect(rows(page).last()).toBeInViewport({ ratio: .95 });
}

async function checkShortcutLayout(page: Page, phone: boolean, label: string) {
  const size = page.viewportSize()!;
  const editor = frame(page);
  const panel = editor.getByRole('dialog', { name: '自定义快捷键' });
  await page.setViewportSize({ ...size, height: 930 });
  await editor.locator('[data-type=edit-mode]').click();
  await editor.getByRole('button', { name: '自定义快捷键' }).click();
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, label + '-shortcuts-fit');
  await page.setViewportSize({ ...size, height: 440 });
  await expect.poll(() => panel.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await panel.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').width)).toBe('8px');
  if (phone) {
    const { x, y, width, height } = (await panel.boundingBox())!;
    await swipeUp(page, x + width / 2, y + height - 24, y + 16, 4);
  } else {
    await panel.hover();
    await page.mouse.wheel(0, 1200);
  }
  const save = panel.getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeInViewport({ ratio: .99 });
  await capture(page, label + '-shortcuts-end');
  await save.click();
  await expect(panel).toBeHidden();
  await page.setViewportSize(size);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) for (const size of [14, 18]) {
    test(mode + ' list, toolbar and scrolling ' + (dark ? 'dark ' : 'light ') + size, async ({ page }) => {
      const phone = mode === 'phone';
      const label = mode + '-' + (dark ? 'dark-' : 'light-') + size;
      await page.setViewportSize(phone ? { width: 393, height: 810 } : { width: 994, height: 732 });
      const cloud = new Directory();
      await startNotes(page, { mode, dark, size, cloud });
      await visit(page, mode, label + '-entry');
      await create(page);
      const font = await page.locator('.notes-page').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      const compact = mode === 'local' || mode === 'remote';
      if (size === 14) expect(font).toBe(compact ? 12 : 14);
      else expect(font).toBeGreaterThan(compact ? 12 : 14);
      expect(await frame(page).locator('.vditor-toolbar').evaluate(el => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1);
      await expect(body(page)).toBeVisible();
      await expectNoteInsets(page);
      await capture(page, label + '-narrow');
      await checkShortcutLayout(page, phone, label);
      await back(page);
      const list = page.locator('.notes-rows');
      expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      await capture(page, label + '-fits');
      await rows(page).first().click({ button: 'right' });
      const actions = page.locator('.notes-file-menu').getByRole('menuitem');
      await expect(actions).toHaveText(['重命名', '导入 Markdown', '导出 Markdown', '删除']);
      await actions.last().click({ trial: true, timeout: 5000 });
      for (const action of await actions.all()) {
        await expect(action).toBeInViewport({ ratio: .99 });
        expect(await action.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      if (size === 18) await capture(page, label + '-file-menu');
      await page.keyboard.press('Escape');
      await expect(actions).toHaveCount(0);
      cloud.seed(18);
      await sync(page);
      await expect(rows(page)).toHaveCount(19);
      await scrollToLast(page, phone);
      await capture(page, label + '-end');
      await page.getByRole('button', { name: '返回发现' }).click();
      await expect(entry(page)).toBeVisible();
    });
  }
}

test.describe('Discover shortcuts', () => {
  for (const mode of ['local', 'remote', 'web'] as const) {
    test(mode + ' supports the same pin menu via mouse and touch', async ({ page }) => {
      await startNotes(page, { mode, cloud: new Directory() });
      await enterDiscovery(page, mode);
      const card = page.getByRole('group', { name: '笔记', exact: true });
      const target = card.getByRole('button', { name: '笔记', exact: true });
      await target.click({ button: 'right' });
      const action = page.getByRole('menuitem', { name: '添加到侧栏' });
      await expect(action).toBeVisible();
      await capture(page, mode + '-light-right-click');
      await page.keyboard.press('Escape');
      await expect(action).toBeHidden();
      const box = (await target.boundingBox())!;
      const session = await page.context().newCDPSession(page);
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
        { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      ] });
      try { await expect(action).toBeVisible(); }
      finally {
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await session.detach();
      }
      await capture(page, mode + '-light-long-press');
      await action.click();
      await expect(card.getByRole('button', { name: '从侧栏移除' })).toBeAttached();
      const navigation = page.locator(mode === 'web' ? '.desktop-sidebar' : '.app-sidebar');
      await navigation.getByRole('button', { name: '笔记', exact: true }).click();
      await expect(page.locator('.notes-page')).toBeVisible();
    });
  }
});
