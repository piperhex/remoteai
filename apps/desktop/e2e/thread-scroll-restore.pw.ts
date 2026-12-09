import { expect, test, type Locator, type Page } from '@playwright/test';
import { threadScrollFixture, type ScrollMode } from './thread-scroll-fixture';

const gap = (viewport: Locator) => viewport.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
const item = (viewport: Locator, id: string) => viewport.locator(`[data-message-id="${id}"]`);

async function readingAnchor(viewport: Locator) {
  return viewport.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const visible = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(element => {
      const rect = element.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > top;
    });
    if (!visible?.dataset.messageId) throw new Error('No visible history message');
    return { id: visible.dataset.messageId, top: visible.getBoundingClientRect().top - top };
  });
}

async function expectSettled(viewport: Locator, expected: { id: string; top: number } | 'bottom') {
  const check = async () => {
    if (expected === 'bottom') return Math.abs(await gap(viewport));
    const actual = await readingAnchor(viewport);
    return actual.id === expected.id ? Math.abs(actual.top - expected.top) : Infinity;
  };
  await expect.poll(check).toBeLessThan(3);
  // Wait past a paint and observer delivery so a correct first frame cannot mask a later jump.
  await viewport.evaluate(() => new Promise<void>(done => {
    let remaining = 15;
    const frame = () => { if (--remaining) requestAnimationFrame(frame); else done(); };
    requestAnimationFrame(frame);
  }));
  expect(await check()).toBeLessThan(3);
}

async function evidence(page: Page, mode: ScrollMode, state: string) {
  await page.screenshot({ path: `../../.codex-tmp/thread-scroll-restore/${mode}-${state}.png`,
    animations: 'disabled' });
}

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const position of ['bottom', 'bottom-after-text-click', 'reading'] as const) {
    test(`${mode}: restores ${position} through a sidebar switch and delayed history refresh`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 850 });
      const fixture = await threadScrollFixture(page, mode);
      const { viewport } = fixture;
      await fixture.open();
      await expect(item(viewport, 'reply-23')).toBeInViewport();
      await viewport.hover({ position: { x: 30, y: 60 } });
      if (position === 'reading') {
        await viewport.getByRole('button', { name: '加载更早的消息', exact: true }).click();
        await expect(item(viewport, 'reply-12')).toBeAttached();
        await item(viewport, 'reply-12').scrollIntoViewIfNeeded();
        await expectSettled(viewport, await readingAnchor(viewport));
      } else {
        await page.mouse.wheel(0, -800);
        await fixture.jump.click();
        await expectSettled(viewport, 'bottom');
      }
      const expected = position === 'reading' ? await readingAnchor(viewport) : 'bottom';
      await evidence(page, mode, `${position}-before`);
      await fixture.switchAway();
      await expect(item(viewport, 'reply-100')).toBeInViewport();
      fixture.grow();
      fixture.hold();
      try {
        await fixture.open();
        await expect.poll(fixture.reads).toBeGreaterThan(0);
        if (expected === 'bottom') await expect(item(viewport, 'reply-23')).toBeInViewport();
        if (position === 'bottom-after-text-click') {
          await item(viewport, 'reply-23').locator('p').last().click();
        }
      } finally { fixture.release(); }
      if (expected === 'bottom') await expect(item(viewport, 'reply-24')).toBeInViewport();
      await expectSettled(viewport, expected);
      await expect(fixture.jump).toHaveCount(expected === 'bottom' ? 0 : 1);
      await evidence(page, mode, `${position}-return`);
    });
  }

  test(`${mode}: an old page arriving after a second switch cannot reopen history`, async ({ page }) => {
    const fixture = await threadScrollFixture(page, mode);
    const { viewport } = fixture;
    await fixture.open();
    await expect(item(viewport, 'reply-23')).toBeInViewport();
    fixture.hold(true);
    try {
      await viewport.hover({ position: { x: 30, y: 60 } });
      await page.mouse.wheel(0, -100_000);
      await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBe(0);
      await page.mouse.wheel(0, -120);
      await expect.poll(() => fixture.windows.some(window => window.older)).toBe(true);
      await fixture.jump.click();
      await expectSettled(viewport, 'bottom');
      await fixture.switchAway();
      await expect(item(viewport, 'reply-100')).toBeInViewport();
      fixture.grow();
      await fixture.open();
      await expect(item(viewport, 'reply-24')).toBeInViewport();
    } finally { fixture.release(); }
    await expect.poll(fixture.finishedHeldReads).toBeGreaterThan(0);
    await expectSettled(viewport, 'bottom');
    await expect(item(viewport, 'reply-12')).toHaveCount(0);
    await expect(fixture.jump).toHaveCount(0);
  });
}

for (const mode of ['web', 'remote'] as const) {
  test(`${mode}: reopening evicted history reads only the latest page`, async ({ page }) => {
    const fixture = await threadScrollFixture(page, mode, true);
    const { viewport } = fixture;
    await fixture.open();
    await expect(item(viewport, 'reply-23')).toBeInViewport();
    await viewport.getByRole('button', { name: '加载更早的消息', exact: true }).click();
    await item(viewport, 'reply-12').scrollIntoViewIfNeeded();
    await expect(fixture.jump).toBeVisible();
    await fixture.switchAway();
    await expect(item(viewport, 'reply-100')).toBeInViewport();
    for (const [index, name] of fixture.otherTitles.entries()) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(item(viewport, `reply-${200 + index}`)).toBeInViewport();
    }
    fixture.grow();
    const earlier = fixture.reads();
    await fixture.open();
    await expect(item(viewport, 'reply-24')).toBeInViewport();
    await expectSettled(viewport, 'bottom');
    await expect(fixture.jump).toHaveCount(0);
    const reopened = fixture.windows.slice(earlier);
    expect(reopened.length).toBeGreaterThan(0);
    expect(reopened.every(window => !window.older && !window.start)).toBe(true);
    await evidence(page, mode, 'evicted-return');
  });
}
