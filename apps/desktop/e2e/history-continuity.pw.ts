import { expect, test, type Locator, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import type { GuiEvent } from '../../../shared/conversation/types';
import type { HistoryWindow } from '../../../shared/remote-chat/historyPage';
import { localBackend } from './cli-gui-support';

const requireFixture = createRequire(import.meta.url);
const { denseHistory, liveReply, multiTurnHistory } =
  requireFixture('../../../shared/remote-chat/testing/denseHistory') as
    typeof import('../../../shared/remote-chat/testing/denseHistory');

type Mode = 'local' | 'remote' | 'web' | 'phone';

type Hold = (window: HistoryWindow) => Promise<void>;

async function settleHistory(page: Page) {
  await page.waitForFunction(() => !(window as Window & { historyPending: () => boolean }).historyPending());
}

async function openRecording(page: Page, mode: Mode, hold?: Hold, thread = denseHistory) {
  const { turns: _turns, ...summary } = thread;
  await localBackend(page, true, { threads: [summary] });
  if (mode === 'local') {
    await page.route('**/__codex_switch__/api/invoke', async route => {
      const { command, args } = route.request().postDataJSON();
      if (command !== 'codex_gui_request' || args.request.operation !== 'read') return route.fallback();
      const data = { thread, page: { hasMore: false } };
      return route.fulfill({ json: { ok: true, result: { data } } });
    });
  } else {
    await page.route('**/__thread_history__', async route => {
      const { operation, window } = route.request().postDataJSON();
      if (window?.older || window?.newer) await hold?.(window);
      if (operation === 'list') return route.fulfill({ json: { data: [summary], nextCursor: null } });
      return route.fulfill({ json: { thread, fullHistory: true } });
    });
  }
  const host = mode === 'phone' ? 'web' : mode;
  await page.goto(`/e2e/cli-gui-harness.html?mode=${host}&historyFixture&deferProcesses`, {
    waitUntil: 'domcontentloaded',
  });
  if (mode === 'phone') await page.getByRole('button', { name: '打开聊天列表' }).click();
  const conversation = page.getByRole('button', { name: summary.name!, exact: true }).first();
  await conversation.click();
  if (mode === 'phone') await expect(conversation).not.toBeInViewport();
  const list = page.getByLabel(mode === 'local' ? '对话消息' : '聊天记录', { exact: true });
  await expect(list.locator('[data-message-id="latest"]')).toBeInViewport();
  return list;
}

async function records(list: Locator) {
  return list.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const rows = [...node.querySelectorAll<HTMLElement>('[data-message-id^="reply-"]')];
    const tops: Record<number, number> = {};
    const visible: number[] = [];
    for (const row of rows) {
      const id = Number(row.dataset.messageId!.slice(6));
      tops[id] = row.getBoundingClientRect().top - bounds.top;
      if (tops[id] >= 0 && tops[id] < bounds.height - 30) visible.push(id);
    }
    return { last: rows.at(-1)?.dataset.messageId,
      tops, visible,
      atStart: Boolean(node.querySelector('[data-message-id="request"]')),
      atEnd: Boolean(node.querySelector('[data-message-id="latest"]')),
      offset: node.scrollTop, range: node.scrollHeight - node.clientHeight,
      summary: Boolean(node.querySelector('[data-message-id="recording:summary"]')) };
  });
}

async function swipe(list: Locator, step: number) {
  const page = list.page();
  const box = (await list.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2 + step / 2;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const fraction of [0.2, 0.5, 0.8, 1]) {
      const point = { x, y: y - step * fraction };
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
    }
    // Pause before lifting so the test measures paging independently of fling speed.
    await page.waitForTimeout(120);
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

async function traverse(list: Locator, step: number, shot: string, phone: boolean) {
  const seen = new Set<number>();
  const target = list.locator(`[data-message-id="${step < 0 ? 'request' : 'latest'}"]`);
  let previous: Awaited<ReturnType<typeof records>> | undefined;
  for (let i = 0; i < 60; i++) {
    const sample = await records(list);
    // Check the movement itself. A jump can leave every reply visible for at least one frame.
    if (previous) {
      const anchor = previous.visible.find(id => sample.tops[id] !== undefined);
      expect(anchor, 'The new page should overlap the previous viewport').toBeDefined();
      const moved = (previous.tops[anchor!] - sample.tops[anchor!]) * Math.sign(step);
      // Touch input measures the finger's travel, including the browser's gesture threshold.
      expect(moved).toBeGreaterThanOrEqual(-2);
      expect(moved).toBeLessThanOrEqual(Math.abs(step) + (phone ? 24 : 2));
    }
    previous = sample;
    if (sample.summary) expect(sample.last).toBe('reply-12');
    if (sample.visible.includes(6) && (!seen.has(6) || sample.visible.includes(5) && sample.visible.includes(7))) {
      await list.page().screenshot({ path: shot, caret: 'initial' });
    }
    const ordered = step < 0 ? [...sample.visible].reverse() : sample.visible;
    ordered.forEach(index => seen.add(index));
    if (step < 0 ? sample.atStart && sample.offset < 2 : sample.atEnd && sample.range - sample.offset < 2) break;
    if (phone) await swipe(list, step);
    else await list.page().mouse.wheel(0, step);
    await list.page().waitForTimeout(150);
    await settleHistory(list.page());
  }
  await expect(target).toBeInViewport();
  const expected = Array.from({ length: 12 }, (_, i) => i + 1);
  expect([...seen]).toEqual(step < 0 ? expected.reverse() : expected);
}

async function verifyLiveTail(list: Locator) {
  await expect(list.page().getByRole('button', { name: '回到底部', exact: true })).toHaveCount(0);
  await list.page().evaluate(event => {
    const { emitRemoteGuiEvent } = window as Window & { emitRemoteGuiEvent: (event: GuiEvent) => void };
    emitRemoteGuiEvent(event);
  }, liveReply);
  await expect(list.locator('[data-message-id="live-message"]')).toBeInViewport({ ratio: 0.99 });
  await expect.poll(() => list.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight))
    .toBeLessThan(2);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) test.describe(mode, () => {
  const phone = mode === 'phone';
  test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1536, height: 950 },
    isMobile: phone, hasTouch: phone });
  const cases = ['standard'];
  if (mode === 'remote' || mode === 'web') cases.push('large');
  if (mode !== 'local') cases.push('multiple turns');
  for (const scenario of cases) {
    test(`${scenario}: reads every reply past long tool groups in both directions`, async ({ page }, info) => {
      test.setTimeout(90_000);
      if (!phone && scenario !== 'standard') await page.setViewportSize({ width: 2560, height: 1530 });
      const thread = scenario === 'multiple turns' ? multiTurnHistory() : denseHistory;
      const list = await openRecording(page, mode, undefined, thread);
      await page.screenshot({ path: info.outputPath(`${mode}-latest.png`), caret: 'initial' });
      if (!phone) await list.hover({ position: { x: 12, y: 45 } });
      await traverse(list, -200, info.outputPath(`${mode}-older.png`), phone);
      await page.screenshot({ path: info.outputPath(`${mode}-first.png`), caret: 'initial' });
      await traverse(list, 200, info.outputPath(`${mode}-newer.png`), phone);
      await page.screenshot({ path: info.outputPath(`${mode}-end.png`), caret: 'initial' });
      if (mode !== 'local') {
        await verifyLiveTail(list);
        await page.screenshot({ path: info.outputPath(`${mode}-live.png`), caret: 'initial' });
      }
    });
  }
});

for (const direction of ['older', 'newer'] as const) {
  test(`ignores a delayed ${direction} page after reversing`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1536, height: 950 });
    let release = () => {};
    let holding = false;
    const list = await openRecording(page, 'remote', async window => {
      if (!window[direction]) return;
      holding = true;
      return new Promise<void>(done => { release = done; });
    });
    await list.hover({ position: { x: 12, y: 45 } });
    await page.mouse.wheel(0, -10000);
    const older = direction === 'older';
    if (!older) {
      await expect(list.locator('[data-message-id="reply-6"]')).toBeAttached();
      // The first pulls can still include the live tail in the on-screen overlap.
      for (let i = 0; i < 4 && (await records(list)).atEnd; i++) {
        const first = await list.locator('[data-message-id]').first().getAttribute('data-message-id');
        await page.mouse.wheel(0, -10000);
        await expect(list.locator('[data-message-id]').first()).not.toHaveAttribute('data-message-id', first!);
      }
      expect((await records(list)).atEnd).toBe(false);
      await page.mouse.wheel(0, 10000);
    }
    await expect.poll(() => holding).toBe(true);
    await page.mouse.wheel(0, older ? 700 : -800);
    await expect.poll(async () => {
      const { offset, range } = await records(list);
      return older ? offset : range - offset;
    }).toBeGreaterThan(650);
    const visible = (await records(list)).visible;
    expect(visible.length).toBeGreaterThan(0);
    const row = list.locator(`[data-message-id="reply-${visible[0]}"]`);
    await expect(row).toBeInViewport();
    const top = (await row.boundingBox())!.y;
    release();
    await settleHistory(page);
    await expect(row).toBeInViewport();
    expect(Math.abs((await row.boundingBox())!.y - top)).toBeLessThan(3);
    await page.screenshot({ path: info.outputPath(`remote-reversed-${direction}.png`), caret: 'initial' });
  });
}
