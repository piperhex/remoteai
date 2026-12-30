import { expect, test, type Locator } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localBackend, nativeShell } from './cli-gui-support';
import { runningFixtureThreads } from './running-conversations-fixture';

const evidence = resolve('../../.codex-tmp/running-conversation-tps');

async function checkRunningRing(icon: Locator) {
  await expect(icon).toBeVisible();
  await expect(icon).toHaveCSS('mask-image', /^url\(/);
  const start = await icon.screenshot();
  await expect.poll(async () => !(await icon.screenshot()).equals(start)).toBe(true);
}

for (const mode of ['local', 'remote', 'web']) {
  for (const enlarged of [false, true]) {
    test(`${mode}: ${enlarged ? 'dark enlarged narrow' : 'light default'} running list`, async ({ page }) => {
      await mkdir(evidence, { recursive: true });
      await page.setViewportSize({ width: enlarged ? 960 : 1440, height: 900 });
      const threads = runningFixtureThreads();
      await localBackend(page, true, { threads });
      if (mode === 'local') await nativeShell(page);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&running${mode === 'local' ? '&native' : ''}`
        + (enlarged ? '&large&dark' : ''));
      const panel = page.locator('[data-running-conversations]');
      const list = panel.locator('[data-running-conversations-list]');
      const rows = list.getByRole('button');
      await expect(rows).toHaveCount(8);
      const indicators = page.locator('svg[aria-label="正在回复"]');
      const panelIndicators = list.locator('svg[aria-label="正在回复"]');
      await expect(panelIndicators).toHaveCount(8);
      await checkRunningRing(panelIndicators.first());
      expect(await indicators.count()).toBeGreaterThan(8);
      expect(await indicators.evaluateAll(icons => icons.some(icon => icon.getAnimations().length > 0))).toBe(false);
      const average = panel.locator('[data-running-average]');
      await expect(average).toHaveText('50.0 TPS');
      for (const [index, value] of ['48.0 TPS', '72.0 TPS', '', '0.0 TPS'].entries()) {
        await expect(rows.nth(index)).toHaveAccessibleDescription(value);
      }
      await expect(rows.nth(2)).not.toContainText('TPS');
      const dimensions = await list.evaluate(node => ({ height: node.clientHeight, scroll: node.scrollHeight,
        row: node.firstElementChild!.getBoundingClientRect().height }));
      expect(dimensions.height).toBeCloseTo(5 * dimensions.row, 0);
      expect(dimensions.scroll).toBeGreaterThan(dimensions.height);
      const label = `${mode}-${enlarged ? 'dark-20px-960' : 'light-14px-1440'}`;
      await page.screenshot({ path: resolve(evidence, `${label}-expanded.png`) });
      await panel.screenshot({ path: resolve(evidence, `${label}-panel.png`) });
      await panel.getByRole('button', { name: '收起对话列表', exact: true }).click();
      await expect(list).toHaveCount(0);
      await checkRunningRing(indicators.first());
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(indicators.first()).toHaveCSS('mask-image', 'none');
      await expect(indicators.first()).not.toHaveCSS('stroke', 'none');
      await page.screenshot({ path: resolve(evidence, `${label}-reduced-motion.png`) });
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await expect(indicators.first()).toHaveCSS('mask-image', /^url\(/);
      expect((await panel.boundingBox())!.width).toBeLessThan(65);
      await page.screenshot({ path: resolve(evidence, `${label}-collapsed.png`) });
      await panel.getByRole('button', { name: '展开对话列表', exact: true }).click();
      await page.evaluate(() => (window as unknown as {
        archiveRunningConversations(): void;
      }).archiveRunningConversations());
      await expect(rows).toHaveCount(8);
      await rows.last().scrollIntoViewIfNeeded();
      expect(await list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
      await rows.last().click();
      await expect(page.locator(mode === 'local' ? '.workspace-toolbar > div > strong' : '.chat-header h2'))
        .toHaveText(threads[7].name!);
      await expect(rows.last()).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('.chat-processing-status .chat-spinner')).not.toBeVisible();
      expect(await page.evaluate(() => (window as unknown as {
        runningConversationArchived(): boolean;
      }).runningConversationArchived())).toBe(false);
      await expect(page.locator('.chat-error')).toHaveCount(0);
      expect(await rows.last().evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
      await page.screenshot({ path: resolve(evidence, `${label}-scrolled-selected.png`) });
      const finish = async (count: number) => {
        threads.slice(0, count).forEach(thread => {
          thread.status = { type: 'idle' };
          thread.turns = thread.turns!.map(turn => ({ ...turn, status: 'completed' }));
        });
        await page.evaluate(({ mode, count, threads }) => {
          const fixture = window as unknown as {
            finishRunningConversations(count: number): void;
            emitNativeTestEvent(name: string, payload: unknown): void;
          };
          if (mode !== 'local') fixture.finishRunningConversations(count);
          else threads.slice(0, count).forEach(thread => fixture.emitNativeTestEvent('codex-gui-event', {
            method: 'turn/completed', params: { threadId: thread.id, turn: thread.turns![0] },
          }));
        }, { mode, count, threads });
      };
      await finish(3);
      await expect(rows).toHaveCount(5);
      await expect(average).toHaveText('46.0 TPS');
      expect(await list.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
      await finish(8);
      await expect(panel).toHaveCount(0);
      await expect(indicators).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
}

test('mobile Web keeps the running indicators when opening a conversation from the drawer', async ({ page }) => {
  await mkdir(evidence, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const threads = runningFixtureThreads();
  await localBackend(page, true, { threads });
  await page.goto('/e2e/cli-gui-harness.html?mode=web&running');
  await page.locator('.chat-list-button').click();
  const row = page.locator('.chat-drawer').getByRole('button', { name: threads[0].name!, exact: true });
  await expect(page.locator('.chat-list-button')).toHaveAttribute('aria-expanded', 'true');
  await expect(row).toBeInViewport({ ratio: 1 });
  const marker = row.locator('svg[aria-label="正在回复"]');
  await expect(marker).toBeVisible();
  await expect(marker).toHaveCSS('animation-name', 'chat-spin');
  await page.screenshot({ path: resolve(evidence, 'web-phone-390-list.png') });
  await row.click();
  await expect(page.locator('.chat-drawer')).not.toBeVisible();
  await expect(page.locator('.chat-processing-status .chat-spinner')).toBeVisible();
  await page.screenshot({ path: resolve(evidence, 'web-phone-390-active.png') });
});
