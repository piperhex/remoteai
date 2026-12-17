import { expect, test, type Locator, type Page } from '@playwright/test';
import type { GuiEvent, Thread, Turn } from '../../../shared/conversation/types';
import type { HistoryWindow } from '../../../shared/remote-chat/historyPage';
import { localBackend } from './cli-gui-support';

const title = '项目进度记录';
const thread: Thread = { id: 'rolling', name: title, preview: '', cwd: 'F:/projects/remoteai', updatedAt: 10 };
const record = (index: number): Turn => ({
  id: `turn-${index}`, status: 'completed', items: [{ id: `reply-${index}`, type: 'agentMessage', phase: 'final_answer',
    text: `### 进度记录 ${index}\n\n已检查项目文件、处理消息和运行结果，继续核对下一组记录。` }],
});
const turns = Array.from({ length: 70 }, (_, index) => record(index));

async function addReplies(page: Page, count: number) {
  const next = record(70);
  next.items = Array.from({ length: count }, (_, i) => record(70 + i).items[0]);
  await page.evaluate(({ threadId, turn }) => {
    const { emitRemoteGuiEvent } = window as Window & { emitRemoteGuiEvent: (event: GuiEvent) => void };
    emitRemoteGuiEvent({ method: 'turn/started', params: { threadId, turn: { ...turn, status: 'inProgress' } } });
  }, { threadId: thread.id, turn: next });
}

async function checkLiveReply(page: Page, viewport: Locator, path: string) {
  const reply = viewport.locator('[data-message-id="reply-70"]');
  await expect(reply).toBeInViewport({ ratio: 0.99 });
  await expect.poll(() => viewport.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeLessThan(2);
  await page.screenshot({ path });
}

test('local Codex scrolls forward through a long conversation and resumes following replies', async ({ page }, info) => {
  const conversation = { thread, turns, activeTurn: null, error: '', tokens: 0 };
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.route('**/history-fixture.json', route => route.fulfill({ json: conversation }));
  await page.goto('/e2e/tool-history-harness.html');
  const viewport = page.getByLabel('对话消息');
  const reply = (index: number) => viewport.locator(`[data-message-id="reply-${index}"]`);
  await expect(reply(69)).toBeInViewport();
  await viewport.hover({ position: { x: 15, y: 40 } });
  for (const index of [50, 40, 30, 20]) {
    await page.mouse.wheel(0, -10_000);
    await expect(reply(index)).toBeAttached();
    await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  }
  await expect(reply(69)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('local-reading.png') });
  for (const end of [49, 59]) {
    await page.mouse.wheel(0, 10_000);
    await expect(reply(end + 1)).toBeAttached();
    await page.mouse.wheel(0, 210);
    await expect(reply(end)).toBeInViewport();
    await expect(reply(end + 1)).toBeInViewport();
    if (end === 49) await page.screenshot({ path: info.outputPath('local-continued.png') });
  }
  await page.mouse.wheel(0, 10_000);
  await expect(reply(69)).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByRole('button', { name: '回到最新消息' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('local-latest.png') });
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent('conversation-fixture', { detail })),
    { ...conversation, turns: [...turns, record(70)] });
  await checkLiveReply(page, viewport, info.outputPath('local-following.png'));
});

// Use a small wire budget to exercise multiple window changes without hundreds of gestures.
async function open(page: Page, mode: 'remote' | 'web', phone: boolean, pause: () => Promise<void>) {
  await localBackend(page, true, { threads: [thread] });
  await page.route('**/__thread_history__', async route => {
    const { operation, window } = route.request().postDataJSON() as {
      operation: string; window?: HistoryWindow;
    };
    if (operation === 'list') return route.fulfill({ json: { data: [thread], nextCursor: null } });
    if (window?.newer) await pause();
    const cursor = turns.findIndex(turn => turn.id === window?.start?.turnId);
    const start = cursor < 0 ? turns.length - 10 : Math.max(0, cursor - (window?.older ? 10 : 0));
    const first = turns[start];
    return route.fulfill({ json: { thread: { ...thread, turns: turns.slice(start, start + 20) },
      page: { hasMore: start > 0, hasNewer: start + 20 < turns.length,
        start: { turnId: first.id, itemId: first.items[0].id } } } });
  });
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&historyFixture`, { waitUntil: 'domcontentloaded' });
  if (phone) await page.getByRole('button', { name: '打开聊天列表' }).click();
  await page.getByRole('button', { name: title, exact: true }).first().click();
  const viewport = page.getByLabel('聊天记录', { exact: true });
  await expect(viewport.locator('[data-message-id="reply-69"]')).toBeInViewport();
  for (const index of [50, 40, 30, 20]) {
    await viewport.evaluate(node => { node.scrollTop = 0; });
    await expect(viewport.locator(`[data-message-id="reply-${index}"]`)).toBeAttached();
    await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  }
  await expect(viewport.locator('[data-message-id="reply-69"]')).toHaveCount(0);
  return viewport;
}

async function swipe(page: Page, viewport: Locator) {
  const bounds = (await viewport.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height * 0.8;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const dy of [30, 80, 140, 220, 280]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - dy }] });
    }
    // Settle the finger before lifting to keep momentum from skipping a second window.
    await page.waitForTimeout(120);
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 280 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

async function resumePage(viewport: Locator, release: () => void, first: number) {
  const anchor = await viewport.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')]
      .find(item => item.getBoundingClientRect().bottom > top)!;
    return { id: row.dataset.messageId!, top: row.getBoundingClientRect().top };
  });
  release();
  const rows = viewport.locator('[data-message-id^="reply-"]');
  await expect(rows.last()).toHaveAttribute('data-message-id', `reply-${first + 19}`);
  const kept = viewport.locator(`[data-message-id="${anchor.id}"]`);
  await expect.poll(async () => Math.abs((await kept.boundingBox())!.y - anchor.top)).toBeLessThan(3);
  const indices = await rows.evaluateAll(nodes =>
    nodes.map(node => Number(node.getAttribute('data-message-id')!.slice(6))));
  expect(indices).toEqual(Array.from({ length: 20 }, (_, index) => first + index));
}

async function openShortPage(page: Page, mode: 'remote' | 'web', phone: boolean) {
  await localBackend(page, true, { threads: [thread] });
  let reads = 0;
  await page.route('**/__thread_history__', async route => {
    const { operation, window } = route.request().postDataJSON() as { operation: string; window?: HistoryWindow };
    if (operation === 'list') return route.fulfill({ json: { data: [thread], nextCursor: null } });
    if (window?.newer) reads++;
    const first = window?.older || window?.newer ? 68 : 69;
    const partial = Boolean(window?.older);
    await route.fulfill({ json: {
      thread: { ...thread, turns: turns.slice(first, partial ? 69 : 70) },
      page: { hasMore: first === 69, hasNewer: partial, start: { turnId: `turn-${first}`, itemId: `reply-${first}` } },
    } });
  });
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&historyFixture`, { waitUntil: 'domcontentloaded' });
  if (phone) await page.getByRole('button', { name: '打开聊天列表' }).click();
  await page.getByRole('button', { name: title, exact: true }).first().click();
  const viewport = page.getByLabel('聊天记录', { exact: true });
  await viewport.getByRole('button', { name: '加载更早的消息', exact: true }).click();
  await expect(viewport.locator('[data-message-id="reply-68"]')).toBeInViewport();
  await expect(viewport.locator('[data-message-id="reply-69"]')).toHaveCount(0);
  return { viewport, reads: () => reads };
}

for (const platform of ['remote', 'web', 'phone'] as const) test.describe(platform, () => {
  const phone = platform === 'phone';
  test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 850 },
    isMobile: phone, hasTouch: phone });
  test('continues from a physical bottom that cannot emit a scroll event', async ({ page }, info) => {
    const { viewport, reads } = await openShortPage(page, platform === 'remote' ? 'remote' : 'web', phone);
    const jump = page.getByRole('button', { name: '回到底部', exact: true });
    await expect(jump).toBeVisible();
    expect(await viewport.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThan(2);
    await page.screenshot({ path: info.outputPath(`${platform}-at-end.png`) });
    if (phone) await swipe(page, viewport);
    else {
      await viewport.hover();
      await page.mouse.wheel(400, 20);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, 50);
      await page.keyboard.up('Control');
      expect(reads()).toBe(0);
      await page.mouse.wheel(0, 150);
    }
    await expect(viewport.locator('[data-message-id="reply-69"]')).toBeInViewport();
    await expect(jump).toHaveCount(0);
    expect(reads()).toBe(1);
    await page.screenshot({ path: info.outputPath(`${platform}-rejoined.png`) });
    // No further scroll event can signal that the reader has caught up when both pages fit.
    await addReplies(page, 10);
    await expect(viewport.locator('[data-message-id="reply-79"]')).toBeInViewport({ ratio: 0.99 });
    await expect(jump).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`${platform}-short-following.png`) });
  });
  test('scrolls through bounded history to live messages without the shortcut', async ({ page }, info) => {
    let release = () => {};
    let holding = false;
    const viewport = await open(page, platform === 'remote' ? 'remote' : 'web', phone, () => {
      holding = true;
      return new Promise<void>(done => { release = done; });
    });
    const jump = page.getByRole('button', { name: '回到底部', exact: true });
    await expect(jump).toBeVisible();
    const latest = viewport.locator('[data-message-id="reply-69"]');
    await page.screenshot({ path: info.outputPath(`${platform}-reading.png`) });
    if (!phone) await viewport.hover({ position: { x: 15, y: 40 } });
    for (let round = 0; round < 3; round++) {
      holding = false;
      if (phone) {
        for (let i = 0; i < 10 && !holding && !await latest.count(); i++) await swipe(page, viewport);
      } else await page.mouse.wheel(0, 10_000);
      if (round === 2) {
        // The cached live page overlaps this window. Rejoining it should require no further network read.
        await expect(latest).toBeAttached();
        expect(holding).toBe(false);
        break;
      }
      await expect.poll(() => holding).toBe(true);
      await resumePage(viewport, release, 30 + round * 10);
      if (!round) {
        const next = viewport.locator('[data-message-id="reply-40"]');
        if (!phone) await page.mouse.wheel(0, 210);
        else for (let i = 0; i < 2 && (await next.boundingBox())!.y > 550; i++) await swipe(page, viewport);
        await expect(next).toBeInViewport();
        await expect(viewport.locator('[data-message-id="reply-39"]')).toBeInViewport();
        await page.screenshot({ path: info.outputPath(`${platform}-continued.png`) });
      }
    }
    await expect(latest).toBeAttached();
    const gap = () => viewport.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
    if (phone) {
      for (let i = 0; i < 10 && await gap() > 1; i++) await swipe(page, viewport);
    } else await page.mouse.wheel(0, 10_000);
    await expect.poll(gap).toBeLessThan(2);
    await expect(latest).toBeInViewport({ ratio: 0.99 });
    await expect(jump).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`${platform}-latest.png`) });
    await addReplies(page, 1);
    await checkLiveReply(page, viewport, info.outputPath(`${platform}-following.png`));
  });
});
