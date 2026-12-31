import { expect, type Locator, type Page } from '@playwright/test';
import { start, type HookFixture, type Mode } from './webhooks-fixture';

export async function shot(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  await page.evaluate(async () => {
    // Ant Design starts its entrance animation one frame after mounting the overlay.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const transitions = document.getAnimations().filter(animation => {
      const endTime = animation.effect?.getComputedTiming().endTime;
      return animation.playState === 'running' && typeof endTime === 'number' && endTime < 1500;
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

export async function referenceMessage(page: Page, fixture: HookFixture, index = 0) {
  const before = structuredClone(fixture.messages);
  const previous = fixture.requests.length;
  const syncs = fixture.refreshes;
  await expect(dialog(page).getByRole('textbox', { name: '消息内容' })).toHaveCount(0);
  await button(dialog(page), '引用到草稿').click();
  await expect(panel(page)).toBeHidden({ timeout: 20_000 });
  const requests = fixture.requests.slice(previous);
  expect(fixture.refreshes).toBeGreaterThan(syncs);
  expect(requests.filter(input => input.action === 'open')).toEqual([]);
  expect(fixture.requests.some(input => input.action === 'open' && input.id === before[index].id)).toBe(true);
  expect(requests.filter(input => ['resolve', 'reopen', 'forwardTo', 'forward'].includes(input.action))).toEqual([]);
  expect(fixture.messages).toEqual(before);
}

export async function checkFormScrollbar(page: Page) {
  const body = dialog(page).locator('.ant-modal-body');
  await expect.poll(() => body.evaluate(container => {
    const form = container.firstElementChild!;
    return {
      nested: container.scrollHeight > container.clientHeight + 1,
      color: getComputedStyle(form).scrollbarColor,
      width: getComputedStyle(form, '::-webkit-scrollbar').width,
    };
  })).toEqual({ nested: false, color: 'auto', width: '8px' });
}

export const computerSelect = (page: Page) => dialog(page).locator('.ant-select-selector')
  .filter({ has: page.getByRole('combobox', { name: '执行电脑' }) });

export async function chooseComputer(page: Page, name: string) {
  await computerSelect(page).click();
  await page.getByRole('option').filter({ hasText: name }).click();
}

export async function openList(page: Page, mode: Mode, fixture: HookFixture, size = 14, dark = false) {
  await start(page, mode, fixture, size, dark);
  const entry = button(page.getByRole('group', { name: 'Webhook', exact: true }), 'Webhook');
  await entry.scrollIntoViewIfNeeded();
  if (size === 14 && !dark) await shot(page, mode + '-discovery');
  await entry.click();
  await expect(panel(page)).toBeVisible({ timeout: 25_000 });
}

export async function open(page: Page, mode: Mode, fixture: HookFixture, size = 14, dark = false) {
  await openList(page, mode, fixture, size, dark);
  if (fixture.messages.length && fixture.status === 200) {
    await panel(page).getByRole('list', { name: '收件箱' }).getByRole('button').first().click();
  }
}
