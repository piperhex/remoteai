import { expect, test, type Page } from '@playwright/test';
import { editor, enter, preferences, screenshot } from './mind-map-support';

test.beforeEach(async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enter(page, 'local');
  await map.locator('#templates [data-layout=right]').click();
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(4);
});

async function arrange(page: Page, action: string) {
  const map = editor(page);
  await map.locator('#more').click();
  await map.locator('#menu [data-action=arrange]').click();
  await map.locator('#menu [data-action=' + action + ']').click();
}

// Keep the OS clipboard untouched. Dispatch the same data transfer objects that a keyboard paste provides.
async function clipboard(page: Page, type: 'copy' | 'cut' | 'paste', text = '') {
  return editor(page).locator('.map-container').evaluate((target, { type, text }) => {
    const clipboardData = new DataTransfer();
    if (text) clipboardData.setData('text/plain', text);
    target.dispatchEvent(new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData.getData('text/plain');
  }, { type, text });
}

test('copies rich branches across sheets and undoes a cut without losing the original', async ({ page }) => {
  const map = editor(page);
  const first = map.locator('.rhs .me-tpc').first();
  await first.click();
  await page.keyboard.press('Control+3');
  await clipboard(page, 'paste', '调研\n\t访谈\n验收');
  await expect(map.locator('.me-tpc')).toHaveCount(8);
  await first.click();
  const text = await clipboard(page, 'copy');
  expect(text).toBe('分支主题 1\n\t调研\n\t\t访谈\n\t验收');
  await map.locator('[data-action=newSheet]').click();
  await map.locator('#menu [data-action=untitled]').click();
  await clipboard(page, 'paste', text);
  await expect(map.locator('.me-tpc')).toHaveCount(5);
  const branch = map.locator('.me-tpc').filter({ hasText: '分支主题 1' });
  await expect(branch.locator('.icons')).toContainText('3!');
  await branch.click();
  expect(await clipboard(page, 'cut')).toBe(text);
  await expect(map.locator('.me-tpc')).toHaveCount(1);
  await map.locator('#undo').click();
  await expect(map.locator('.me-tpc')).toHaveCount(5);
  await map.locator('#sheets button').first().click();
  await expect(map.locator('.me-tpc')).toHaveCount(8);
  await expect(first.locator('.icons')).toContainText('3!');
});

test('edits a drilled-down branch, moves it to a new sheet and follows its topic link', async ({ page }) => {
  const map = editor(page);
  const first = map.locator('.rhs .me-tpc').first();
  await first.click();
  await clipboard(page, 'paste', '验收\n\t桌面\n\t手机');
  await first.click();
  await arrange(page, 'focus');
  await expect(map.locator('.me-root .text')).toHaveText('分支主题 1');
  await expect(map.locator('.me-tpc')).toHaveCount(4);
  // The editor requires distinct timestamps for the two pointer releases.
  await map.locator('.me-tpc').filter({ hasText: '桌面' }).dblclick({ delay: 30 });
  await map.locator('#input-box').fill('桌面本地与远程');
  await page.keyboard.press('Enter');
  await screenshot(page, 'local-drill');
  await map.locator('#unfocus').click();
  await expect(map.locator('.me-tpc')).toHaveCount(8);
  await expect(map.locator('.me-main.rhs')).toContainText('桌面本地与远程');
  await first.click();
  await arrange(page, 'moveToSheet');
  await expect(map.locator('#sheets button')).toHaveCount(2);
  await expect(map.locator('.me-root .text')).toHaveText('分支主题 1');
  await map.locator('#sheets button').first().click();
  await expect(map.locator('.me-tpc')).toHaveCount(5);
  await screenshot(page, 'local-branch-link');
  await map.locator('.topic-link').click();
  await expect(map.locator('.me-tpc')).toHaveCount(4);
  await expect(map.locator('.me-root .text')).toHaveText('分支主题 1');
  await expect(map.locator('.me-main.rhs')).toContainText('桌面本地与远程');
});

test('protects the last sheet, changes hierarchy and cancels an inline edit', async ({ page }) => {
  const map = editor(page);
  await map.locator('#sheets button').click({ button: 'right' });
  await expect(map.locator('#menu [data-action=deleteSheet]')).toBeDisabled();
  await page.keyboard.press('Escape');
  const second = map.locator('.me-tpc').filter({ hasText: '分支主题 2' });
  await second.click();
  await arrange(page, 'demote');
  await expect(map.locator('.me-children').first()).toContainText('分支主题 2');
  await page.keyboard.press('Shift+Tab');
  await expect(map.locator('.rhs > .me-wrapper')).toHaveCount(4);
  await page.keyboard.press('Alt+ArrowUp');
  await expect(map.locator('.rhs .me-tpc').first()).toHaveText('分支主题 2');
  await page.keyboard.press('F2');
  await map.locator('#input-box').fill('取消此次编辑');
  await page.keyboard.press('Escape');
  await expect(second).toBeVisible();
  await page.keyboard.press('Control+d');
  await expect(second).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(second).toHaveCount(1);
});
