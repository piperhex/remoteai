import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';

export type Mode = 'local' | 'remote' | 'web';
export type Width = 'wide' | 'narrow' | 'phone' | 'phone-large';
export const dialog = (page: Page) => page.locator('.git-sync-dialog:visible');
export const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true });
export const check = (page: Page | Locator, name: string) => page.getByRole('checkbox', { name, exact: true });

export async function setGitDocumentVisible(page: Page, visible: boolean) {
  await page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: value ? 'visible' : 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible);
}

export async function calls(page: Page) {
  const recorded = await page.locator('body').getAttribute('data-git-sync-calls');
  return JSON.parse(recorded ?? '[]');
}

export async function open(page: Page, mode: Mode, width: Width, flags = '') {
  const enlarged = width === 'narrow' || width === 'phone-large';
  await page.setViewportSize({ width: width === 'wide' ? 1440 : width === 'narrow' ? 940 : 390,
    height: width === 'wide' ? 960 : width === 'phone-large' ? 740 : 880 });
  await page.goto('/e2e/workspace-drawer-harness.html?mode=' + mode + '&workflows'
    + (enlarged ? '&dark&font=20' : '&font=14') + flags);
  await expect(button(page, mode === 'web' ? '打开工具' : '打开 Git')).toBeVisible({ timeout: 60_000 });
  if (mode === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  if (!flags.includes('syncNewFolder')) await expect(button(page, '切换分支')).toBeEnabled();
}

export async function shot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect.poll(() => dialog(page).evaluate(el => getComputedStyle(el).opacity === '1'
    && !el.getAnimations().some(animation => animation.playState === 'running'))).toBe(true);
  await expect.poll(() => dialog(page).locator('.ant-modal-body')
    .evaluate(body => body.scrollWidth <= body.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
}
