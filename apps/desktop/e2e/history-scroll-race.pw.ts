import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Thread } from '../../../shared/conversation/types';

type Mode = 'local' | 'remote' | 'web';
type Destination = 'bottom' | 'shortcut' | 'reading';

function history(first: number) {
  const thread: Thread = { id: 'delayed-history', cwd: '', preview: '', updatedAt: 1,
    turns: Array.from({ length: 20 - first }, (_, offset) => {
      const index = first + offset;
      return { id: `turn-${index}`, status: 'completed', items: [{ id: `message-${index}`,
        type: 'agentMessage', phase: 'final_answer',
        text: `### 检查记录 ${index}\n\n${'这条历史消息用于检查等待加载时的阅读位置。'.repeat(8)}` }] };
    }) };
  return { thread, page: { hasMore: first > 0, start: { turnId: `turn-${first}`, itemId: `message-${first}` } } };
}

async function openHistory(page: Page, mode: Mode, dark: boolean) {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/process-history.json*', async route => {
    const older = new URL(route.request().url()).searchParams.has('cursor');
    if (older) await pending;
    await route.fulfill({ json: history(older ? 0 : 10) });
  });
  await page.goto(`/e2e/process-history-harness.html?mode=${mode}${dark ? '&dark' : ''}`);
  const viewport = page.getByLabel(mode === 'local' ? '对话消息' : '聊天记录');
  await expect(page.locator('[data-message-id="message-19"]')).toBeInViewport();
  return { viewport, finish };
}

async function startLoading(page: Page, viewport: Locator, mode: Mode) {
  const bounds = (await viewport.boundingBox())!;
  await page.mouse.move(bounds.x + 10, bounds.y + 30);
  await page.mouse.wheel(0, -100_000);
  if (mode === 'local') await expect(viewport.getByRole('status')).toContainText('正在加载更早的消息');
  else await expect(page.getByRole('button', { name: '加载中…', exact: true })).toBeDisabled();
}

async function moveWhileLoading(page: Page, viewport: Locator, mode: Mode, destination: Destination) {
  if (destination === 'shortcut') {
    await page.getByRole('button', { name: mode === 'local' ? '回到最新消息' : '回到底部', exact: true }).click();
  } else {
    await page.mouse.wheel(0, destination === 'bottom' ? 100_000 : 600);
  }
  if (destination !== 'reading') {
    await expect.poll(() => viewport.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight))
      .toBeLessThan(2);
  } else await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(400);
  return viewport.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const visible = [...node.querySelectorAll<HTMLElement>('[data-message-id]')]
      .find(entry => entry.getBoundingClientRect().bottom > top)!;
    return { id: visible.dataset.messageId!, top: visible.getBoundingClientRect().top };
  });
}

for (const mode of ['local', 'remote', 'web'] as const) for (const width of [1280, 960]) {
  for (const destination of ['bottom', 'shortcut', 'reading'] as const) {
    test(`${mode} ${width}: delayed history preserves the reader's ${destination} destination`, async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      const { viewport, finish } = await openHistory(page, mode, width === 960);
      await startLoading(page, viewport, mode);
      const anchor = await moveWhileLoading(page, viewport, mode, destination);
      finish();
      if (mode === 'local') await expect(viewport.getByRole('status')).toHaveCount(0);
      else await expect(page.getByRole('button', { name: '加载中…', exact: true })).toHaveCount(0);
      if (destination === 'reading') {
        await expect.poll(() => page.locator(`[data-message-id="${anchor.id}"]`)
          .evaluate((node, top) => Math.abs(node.getBoundingClientRect().top - top), anchor.top)).toBeLessThan(3);
      } else {
        await expect.poll(() => viewport.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight))
          .toBeLessThan(2);
        await expect(page.locator('[data-message-id="message-19"]')).toBeInViewport();
        if (mode === 'local') await expect(page.locator('[data-message-id]')).toHaveCount(10);
      }
      const offsets = await viewport.evaluate(async node => {
        const values: number[] = [];
        for (let frame = 0; frame < 60; frame++) {
          await new Promise(requestAnimationFrame);
          values.push(node.scrollTop);
        }
        return values;
      });
      expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThan(2);
      await page.screenshot({ path: `../../.codex-tmp/history-scroll-race/${mode}-${width}-${destination}.png` });
    });
  }
}
