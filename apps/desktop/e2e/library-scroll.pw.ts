import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { button, capture, dialog, node } from './library-gestures';
import { child, other, setup, top, visit } from './library-support';
import { swipeToEnd } from './mind-map-support';

function directory() {
  const parentId = randomUUID();
  const folders = [{ id: randomUUID(), parentId: '', title: other }, { id: parentId, parentId: '', title: top },
    { id: randomUUID(), parentId, title: child }];
  for (let i = 1; i <= 28; i++) {
    folders.push({ id: randomUUID(), parentId, title: '资料 ' + String(i).padStart(2, '0') });
  }
  return { revision: 1, folders, placements: [] };
}

async function checkPanel(list: Locator, overflow: boolean) {
  const metrics = await list.evaluate(panel => ({
    gap: panel.closest('.notes-library, .ant-modal')!.getBoundingClientRect().right
      - panel.getBoundingClientRect().right,
    track: getComputedStyle(panel, '::-webkit-scrollbar-track').backgroundColor,
    width: getComputedStyle(panel, '::-webkit-scrollbar').width,
    minimum: getComputedStyle(panel, '::-webkit-scrollbar-thumb').minHeight,
    overflow: panel.scrollHeight > panel.clientHeight,
    clipped: panel.scrollWidth > panel.clientWidth,
  }));
  expect(metrics).toEqual({ gap: 0, track: 'rgba(0, 0, 0, 0)', width: '8px', minimum: '36px',
    overflow, clipped: false });
}

async function scrollToLast(page: Page, list: Locator, last: Locator, phone: boolean) {
  if (phone) await swipeToEnd(page, list);
  else {
    await list.hover();
    await page.mouse.wheel(0, 6000);
  }
  await expect(last).toBeInViewport({ ratio: .98 });
}

async function checkDestinations(page: Page, phone: boolean, label: string) {
  const choices = page.locator('.notes-destinations');
  await node(page, top).locator('.notes-grip').click();
  await expect(choices).toBeVisible();
  await expect(dialog(page)).not.toHaveClass(/ant-zoom-/);
  await checkPanel(choices, false);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await node(page, other).locator('.notes-grip').click();
  await expect(choices).toBeVisible();
  await expect(dialog(page)).not.toHaveClass(/ant-zoom-/);
  await checkPanel(choices, true);
  const last = choices.getByRole('button').last();
  await scrollToLast(page, choices, last, phone);
  if (phone) await last.tap();
  else await last.click();
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  await capture(page, label + '-destinations');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  const phone = mode === 'phone';
  test.describe(mode, () => {
    test.use({ viewport: phone ? { width: 393, height: 820 } : { width: 994, height: 732 },
      isMobile: phone, hasTouch: phone });
    for (const dark of [false, true]) for (const size of [14, 18]) {
      for (const kind of ['boards', 'workbooks', 'mind-map'] as const) {
        const label = [kind, mode, dark ? 'dark' : 'light', size].join('-');
        test(label + ' reaches the last nested folder and collapses to a short list', async ({ page }) => {
          await setup(page, kind, { mode, dark, size, tree: directory() });
          await visit(page, kind, mode);
          await expect(node(page, top)).toBeVisible();
          const list = page.locator('.notes-library > .notes-rows');
          await checkPanel(list, false);
          await capture(page, label + '-fits');
          await button(page, '展开全部').click();
          const end = node(page, '资料 28');
          await expect(end).toHaveAttribute('aria-level', '2');
          await checkPanel(list, true);
          await capture(page, label + '-overflow');
          await scrollToLast(page, list, end, phone);
          await capture(page, label + '-end');
          await button(page, '收起全部').click();
          await expect(end).toHaveCount(0);
          await checkPanel(list, false);
          await checkDestinations(page, phone, label);
        });
      }
    }
  });
}
