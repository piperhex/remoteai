import { expect, test, type Page } from '@playwright/test';
import { enterDiscovery, swipeToEnd } from './mind-map-support';
import { Directory } from './replica-support';
import { back, capture, create, draw, editor, elements, entry, rows, start, sync, visit } from './boards-support';

test.use({ hasTouch: true });

async function checkCreateButton(page: Page) {
  const ratios = await page.locator('.boards-primary').evaluateAll(buttons => {
    const luminance = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3).reduce((sum, value, index) => {
      const channel = Number(value) / 255;
      const linear = channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      return sum + linear * [.2126, .7152, .0722][index];
    }, 0);
    return buttons.map(button => {
      const style = getComputedStyle(button);
      const bg = luminance(style.backgroundColor), fg = luminance(style.color);
      return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
    });
  });
  expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5);
}

async function layout(page: Page, phone: boolean, compact: boolean, size: number) {
  const sheet = page.locator('.boards-page');
  const font = await sheet.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  if (size === 14) expect(font).toBe(compact ? 12 : 14);
  else expect(font).toBeGreaterThan(compact ? 12 : 14);
  const list = page.locator('.boards-rows');
  const metrics = await list.evaluate(node => ({
    gap: node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right,
    thumb: getComputedStyle(node, '::-webkit-scrollbar').width,
    min: getComputedStyle(node, '::-webkit-scrollbar-thumb').minHeight,
    track: getComputedStyle(node, '::-webkit-scrollbar-track').backgroundColor,
    overflow: node.scrollHeight > node.clientHeight,
    clipped: node.scrollWidth > node.clientWidth,
  }));
  expect(metrics).toMatchObject({ gap: 0, thumb: '8px', min: '36px', track: 'rgba(0, 0, 0, 0)',
    overflow: true, clipped: false });
  if (phone) await swipeToEnd(page, list);
  else {
    await list.hover();
    await page.mouse.wheel(0, 6000);
  }
  await expect(rows(page).last()).toBeInViewport({ ratio: .95 });
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) for (const size of [14, 18]) {
    const name = mode + '-' + (dark ? 'dark-' : 'light-') + size;
    test(name + ' drawing, search, scaling and scrolling', async ({ page }) => {
      const phone = mode === 'phone';
      await page.setViewportSize(phone ? { width: 393, height: 810 } : { width: 994, height: 732 });
      const cloud = new Directory();
      await start(page, { mode, dark, size, cloud });
      await visit(page, mode, name + '-entry');
      await expect(page.locator('.boards-welcome')).toBeVisible();
      await checkCreateButton(page);
      await capture(page, name + '-empty');
      await create(page);
      await draw(page, 'ellipse');
      await expect.poll(() => elements(page)).toEqual(['ellipse']);
      await expect(page.locator('.boards-status')).toContainText('本机副本');
      const surface = editor(page).locator('.excalidraw').first();
      await expect(surface).toHaveAttribute('class', dark ? /theme--dark/ : /^(?!.*theme--dark)/);
      await capture(page, name + '-canvas');
      const before = cloud.puts.length;
      await editor(page).locator('canvas.interactive').hover();
      await page.mouse.wheel(0, 80);
      await sync(page);
      await back(page);
      const list = page.locator('.boards-rows');
      expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      await capture(page, name + '-fits');
      cloud.seed(16, '设计草图 ');
      await sync(page);
      await expect(rows(page)).toHaveCount(17);
      expect(cloud.puts).toHaveLength(before);
      await layout(page, phone, mode === 'local' || mode === 'remote', size);
      await capture(page, name + '-end');
      const search = page.getByRole('searchbox', { name: '搜索画板名称' });
      await search.fill('露营');
      await expect(rows(page)).toHaveCount(1);
      await search.fill('不存在');
      await expect(page.getByText('没有找到相关画板')).toBeVisible();
      await page.getByRole('button', { name: '返回发现' }).click();
      await expect(entry(page)).toBeVisible();
    });
  }
}

test.describe('Board shortcuts', () => {
  for (const mode of ['local', 'remote', 'web'] as const) {
    test(mode + ' supports the same pin menu via mouse and touch', async ({ page }) => {
      await start(page, { mode, cloud: new Directory() });
      await enterDiscovery(page, mode, 'http://127.0.0.1:15483/web/');
      const card = page.getByRole('group', { name: '画板', exact: true });
      const target = card.getByRole('button', { name: '画板', exact: true });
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
      await navigation.getByRole('button', { name: '画板', exact: true }).click();
      await expect(page.locator('.boards-page')).toBeVisible();
    });
  }
});
