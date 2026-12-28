import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page } from '@playwright/test';

export async function checkOfficePlacement(page: Page, assistant: Locator,
  kind: 'workbooks' | 'presentations', fullscreen: boolean) {
  const editor = page.locator(kind === 'workbooks' ? '.workbook-space:visible' : '.presentation-page:visible');
  const beside = async () => {
    const bounds = (await assistant.boundingBox())!;
    return bounds.x + bounds.width < (await editor.boundingBox())!.x;
  };
  const onRight = () => expect.poll(async () => (await assistant.boundingBox())!.x)
    .toBeGreaterThan(page.viewportSize()!.width / 2);
  const expand = editor.locator('.pf-fullscreen-toggle');
  if (fullscreen) {
    await onRight();
    await expand.click();
  }
  await expect.poll(beside).toBe(true);
  if (kind === 'workbooks') return;
  const toggle = editor.locator('.presentation-bar button[aria-expanded]');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await onRight();
  await toggle.click();
  await expect.poll(beside).toBe(true);
  if (fullscreen) {
    await expand.click();
    await onRight();
  }
  // A deliberate move takes precedence over automatic placement, including across fullscreen changes.
  const move = assistant.getByRole('button', { name: '移动对话窗口' });
  const before = (await assistant.boundingBox())!;
  await move.press('ArrowUp');
  const moved = { ...before, y: before.y - 8 };
  await expect.poll(() => assistant.boundingBox()).toEqual(moved);
  for (const active of [!fullscreen, fullscreen]) {
    await expand.click();
    await expect(editor).toHaveAttribute('data-fullscreen', String(active));
    await expect.poll(() => assistant.boundingBox()).toEqual(moved);
  }
  await move.press('ArrowDown');
}

export async function checkSlideImage(deck: Locator) {
  const frame = deck.frameLocator('iframe');
  // The fixture has an embedded chart as well as an intentionally blocked external image.
  const chart = frame.locator('.pptxv-stage-wrap img[src^="blob:"]:visible').first();
  await expect(chart).toBeVisible();
  await expect.poll(() => chart.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const dismiss = frame.getByText('全部关闭', { exact: true }).first();
  if (await dismiss.isVisible()) await dismiss.click();
}

interface Gesture { touch: boolean; dx?: number; dy?: number; menu?: string }

export async function pointer(page: Page, node: Locator, { touch, dx = 0, dy = 0, menu }: Gesture) {
  const box = (await node.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (!touch) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
    return;
  }
  const client = await page.context().newCDPSession(page);
  try {
    const dispatch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ratio = 0) =>
      client.send('Input.dispatchTouchEvent', { type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx * ratio, y: y + dy * ratio }] });
    await dispatch('touchStart');
    if (dx || dy) for (const ratio of [.25, .5, .75, 1]) await dispatch('touchMove', ratio);
    else if (menu) await expect(page.getByRole('menuitem', { name: menu, exact: true })).toBeVisible();
    await dispatch('touchEnd');
  } finally { await client.detach(); }
}

export async function checkFrame(page: Page, dialog: Locator, touch: boolean) {
  const original = (await dialog.boundingBox())!;
  const move = dialog.getByRole('button', { name: '移动对话窗口' });
  const resize = dialog.getByRole('button', { name: '调整对话窗口大小' }).last();
  await pointer(page, move, { touch, dx: touch ? 0 : -63, dy: -47 });
  await expect.poll(async () => (await dialog.boundingBox())!.y).toBeCloseTo(original.y - 47, 0);
  if (!touch) expect((await dialog.boundingBox())!.x).toBeCloseTo(original.x - 63, 0);
  await pointer(page, resize, { touch, dx: -24, dy: -41 });
  await expect.poll(async () => (await dialog.boundingBox())!.height).toBeCloseTo(original.height - 41, 0);
  expect((await dialog.boundingBox())!.width).toBeCloseTo(original.width - 24, 0);
}

export async function completeTurn(host: Page, reply?: { question: string; answer: string }) {
  return host.evaluate(async reply => {
    const { threadId, attachments } = window.discoveryAgent!;
    const items = reply ? [
      { id: 'question', type: 'userMessage', content: [{ type: 'text', text: reply.question },
        ...(attachments ?? []).map(file => ({ type: 'mention', name: file.name, path: file.path }))] },
      { id: 'response', type: 'agentMessage', text: reply.answer },
    ] : [];
    const event = { method: 'turn/completed', params: { threadId,
      turn: { id: reply ? 'follow-up' : 'example', status: 'completed', items } } };
    if (window.remoteGuiFixture) window.remoteGuiFixture.emitGuiEvent(event);
    else await window.chatTest.emitEvent(event);
    return threadId;
  }, reply);
}

export async function revealReply(dialog: Locator, answer: string) {
  const reply = dialog.getByText(answer, { exact: true });
  await expect(reply).toBeVisible();
  // Returning from a preview can preserve an earlier reading position on small screens.
  const jump = dialog.locator('.chat-scroll-bottom');
  if (await jump.isVisible()) await jump.click();
  await expect(reply).toBeInViewport();
}

export async function answer(host: Page, preview: 'links' | 'all' = 'all') {
  const thumbnail = 'data:image/png;base64,' + readFileSync('src-tauri/icons/32x32.png').toString('base64');
  await host.evaluate(async thumbnail => {
    const { threadId } = window.discoveryAgent!;
    const message = { id: 'reply', type: 'agentMessage', text:
      '已整理好行程，查看 [出发清单](/tmp/report.md) 或 [路线说明](https://guide.example.test/route)。'
      + (thumbnail ? '\n\n![标记图](' + thumbnail + ')' : '') };
    const event = { method: 'turn/started', params: { threadId,
      turn: { id: 'example', status: 'inProgress', items: [message] } } };
    const item = { method: 'item/completed', params: { threadId, turnId: 'example', item: message } };
    if (window.remoteGuiFixture) {
      window.remoteGuiFixture.emitGuiEvent(event);
      window.remoteGuiFixture.emitGuiEvent(item);
    } else {
      await window.chatTest.emitEvent(event);
      await window.chatTest.emitEvent(item);
    }
  }, preview === 'all' ? thumbnail : undefined);
}

export async function checkMenu(page: Page, link: Locator, expected: string[]) {
  const entries = page.locator('.ant-dropdown:visible').getByRole('menuitem');
  await link.click({ button: 'right' });
  await expect(entries).toHaveText(expected);
  await page.keyboard.press('Escape');
  await expect(entries).toHaveCount(0);
  await pointer(page, link, { touch: true, menu: expected[0] });
  await expect(entries).toHaveText(expected);
}
