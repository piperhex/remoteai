import { expect, type Locator, type Page } from '@playwright/test';
import { start, type HookFixture, type Mode } from './webhooks-fixture';

export async function shot(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  await page.evaluate(async () => {
    // Ant Design starts its entrance animation one frame after mounting the overlay.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const transitions = document.getAnimations().filter(animation => {
      const timing = animation.effect?.getComputedTiming();
      return animation.playState === 'running' && timing && timing.endTime < 1500;
    });
    await Promise.allSettled(transitions.map(animation => animation.finished));
  });
  await page.screenshot({
    path: '../../.artifacts/webhooks/screenshots/' + name + '.png', animations: 'disabled', caret: 'initial',
  });
}
export const button = (root: Locator | Page, name: string) => root.getByRole('button', { name, exact: true });
export const panel = (page: Page) => page.getByRole('region', { name: 'Webhook', exact: true });
export const dialog = (page: Page) => page.getByRole('dialog');

export async function open(page: Page, mode: Mode, fixture: HookFixture, size = 14, dark = false) {
  await start(page, mode, fixture, size, dark);
  const entry = button(page.getByRole('group', { name: 'Webhook', exact: true }), 'Webhook');
  await entry.scrollIntoViewIfNeeded();
  if (size === 14 && !dark) await shot(page, mode + '-discovery');
  await entry.click();
  await expect(panel(page)).toBeVisible({ timeout: 25_000 });
}
