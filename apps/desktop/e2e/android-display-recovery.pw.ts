import { test, expect, type Page } from '@playwright/test';
import { dashboard, deviceBridge, relay, type Bridge } from './android-display-host';
import { expression, first, frame, openPanel, selectors } from './android-display-checks';

test.skip(!process.env.REMOTEAI_ANDROID_SERIAL || first !== 'com.google.android.calculator',
  'Select an Android test device with Google Calculator.');

type Fault = 'blocked' | 'decoder' | 'hold' | 'boot' | 'stall' | 'normal';

async function setup(page: Page) {
  const { row, search, canvas } = selectors(page);
  await openPanel(page, 'web');
  await search.fill(first);
  await expect(row(first)).toBeVisible({ timeout: 25_000 });
  await row(first).getByRole('button').first().click();
  await frame(page);
  await page.waitForTimeout(600);
  const bounds = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: bounds.width * .125, y: bounds.height * .47 } });
  await expect.poll(async () => (await expression(canvas)).length).toBeLessThan(350);
  await canvas.press('7');
  await canvas.press('3');
  await expect.poll(async () => (await expression(canvas)).length).toBeGreaterThan(1400);
  await page.waitForTimeout(350);
  return new Set(await expression(canvas));
}

async function attempt(page: Page, fault: Fault) {
  if (fault === 'blocked') {
    await page.evaluate(() => {
      const previous = window.open;
      window.open = () => { window.open = previous; return null; };
    });
  } else if (fault !== 'normal') {
    // The opener is fully loaded. Change only the next guest document, before
    // the module that would initialize its first WebCodecs decoder runs.
    const effect = fault === 'decoder' ? 'window.VideoDecoder = undefined' : 'VideoDecoder.prototype.decode = () => {}';
    const html = '<script>' + effect + '; localStorage.setItem("test.injected","' + fault + '")</script>';
    await page.context().route('**/web/', async route => {
      // Simulate a successfully created window whose app entry never starts.
      if (fault === 'boot') return route.fulfill({ contentType: 'text/html', body: html });
      const response = await route.fetch();
      const source = await response.text();
      await route.fulfill({ response, body: source.replace('<head>', '<head>' + html) });
    }, { times: 1 });
  }
  await selectors(page).tabs.first().click({ button: 'right' });
  const popup = fault === 'blocked' ? undefined : page.waitForEvent('popup');
  await page.getByRole('menuitem', { name: '移动到新窗口' }).click();
  return popup;
}

async function playable(page: Page, reference: Set<number>) {
  const { tabs, canvas } = selectors(page);
  await expect(tabs).toHaveCount(1, { timeout: 18_000 });
  await expect(tabs).toHaveAttribute('aria-selected', 'true');
  await frame(page);
  const score = async () => {
    const ink = await expression(canvas);
    return 2 * ink.filter(i => reference.has(i)).length / (ink.length + reference.size);
  };
  await expect.poll(score).toBeGreaterThan(.84);
  await canvas.press('Backspace');
  await expect.poll(score).toBeLessThan(.65);
  await canvas.press('3');
  await expect.poll(score).toBeGreaterThan(.84);
}

async function beginDrag(page: Page) {
  const tab = (await selectors(page).tabs.first().boundingBox())!;
  await page.mouse.move(tab.x + 14, tab.y + 8);
  await page.mouse.down();
}

function browserOrigin(page: Page) {
  return page.evaluate(() => {
    const frame = Math.max(0, (outerWidth - innerWidth) / 2);
    return { x: screenX + frame, y: screenY + Math.max(0, outerHeight - innerHeight - frame) };
  });
}

async function dragRoundTrip(page: Page, reference: Set<number>) {
  const dock = page.getByRole('tablist');
  const initial = (await dock.boundingBox())!;
  await beginDrag(page);
  await page.mouse.move(initial.x + 50, initial.y + 190, { steps: 5 });
  const opening = page.waitForEvent('popup');
  await page.mouse.up();
  const guest = await opening;
  await expect(selectors(page).tabs).toHaveCount(0, { timeout: 18_000 });
  await playable(guest, reference);
  const origin = await browserOrigin(page);
  const child = await browserOrigin(guest);
  const target = (await dock.boundingBox())!;
  await beginDrag(guest);
  await guest.mouse.move(origin.x + target.x + target.width - 24 - child.x,
    origin.y + target.y + target.height / 2 - child.y);
  await expect(page.getByLabel('松开以插入标签')).toBeVisible();
  await shot(page, 'dock-preview');
  await guest.mouse.up();
  await expect.poll(() => guest.isClosed(), { timeout: 18_000 }).toBe(true);
  await playable(page, reference);
}

async function shot(page: Page, state: string) {
  await page.screenshot({ path: '../../.artifacts/android-tabs/screens/web-recovery-' + state + '.png',
    animations: 'disabled', caret: 'initial' });
}

async function rollback(page: Page, reference: Set<number>, fault: Fault) {
  const child = await attempt(page, fault);
  if (child) {
    await expect.poll(() => page.evaluate(() => localStorage.getItem('test.injected')), { timeout: 12_000 })
      .toBe(fault);
  }
  if (child && fault === 'hold') {
    await expect(page.getByText(/正在移动/)).toBeVisible();
    await expect(child.locator('canvas[data-ready=true]')).toHaveCount(0);
    await shot(page, 'pending');
    await child.close();
  }
  const alert = selectors(page).panel.getByRole('alert');
  await expect(alert).toContainText(fault === 'blocked' ? '弹出窗口' : '已保留在原窗口', { timeout: 18_000 });
  if (child) await expect.poll(() => child.isClosed()).toBe(true);
  await frame(page);
  await shot(page, fault);
  await alert.getByRole('button', { name: '取消' }).click();
  await playable(page, reference);
}

async function recoverOnClose(page: Page, reference: Set<number>, bridge: Bridge) {
  const child = (await attempt(page, 'normal'))!;
  await expect(selectors(page).tabs).toHaveCount(0, { timeout: 18_000 });
  await playable(child, reference);
  const commands = bridge.calls.length;
  await child.close();
  await playable(page, reference);
  await shot(page, 'recovered');
  const inputs = bridge.calls.slice(commands).filter(request => request.action === 'input');
  expect(new Set(inputs.map(input => input.binding)).size).toBe(1);
}

async function returnInterrupted(page: Page, bridge: Bridge, id: string, reference: Set<number>) {
  const child = (await attempt(page, 'normal'))!;
  const { panel, tabs, button } = selectors(page);
  await expect(tabs).toHaveCount(0, { timeout: 18_000 });
  await frame(child);
  await button('返回发现').click();
  await expect(panel).toHaveCount(0);
  // Only the dashboard's state response is interrupted. The original display
  // remains alive so we can verify there was no launch or restart on return.
  bridge.reportInterruption(id);
  const message = '画面连接已断开，请检查设备连接。';
  await expect(child.getByText(message, { exact: true })).toBeVisible();
  await selectors(child).tabs.first().click({ button: 'right' });
  await child.getByRole('menuitem', { name: '移回主页面' }).click();
  await expect.poll(() => child.isClosed()).toBe(true);
  await expect(tabs).toHaveCount(1);
  await expect(panel.getByText(message, { exact: true })).toBeVisible();
  await shot(page, 'returned-offline');
  bridge.reportInterruption();
  await button('刷新设备和应用').click();
  await playable(page, reference);
}

test('Web restores the original controller after a blocked, failed or lost target', async ({ page, context }) => {
  test.setTimeout(200_000);
  page.setDefaultTimeout(20_000);
  const server = await relay(context);
  const bridge = deviceBridge();
  try {
    await dashboard(page, bridge, server.endpoint, { mode: 'web', dark: true, large: false });
    const reference = await setup(page);
    const { sessions } = await bridge.state();
    const start = bridge.calls.length;
    const before = context.pages().length;
    for (const fault of ['blocked', 'decoder', 'hold', 'stall', 'boot'] as const) {
      const since = bridge.calls.length;
      await rollback(page, reference, fault);
      expect(context.pages()).toHaveLength(before);
      if (fault === 'stall') {
        // The target never painted. Only its bounded recovery requests are allowed.
        const resets = new Map<string, number>();
        for (const call of bridge.calls.slice(since)) {
          if (call.action === 'reset') resets.set(call.binding, (resets.get(call.binding) ?? 0) + 1);
        }
        expect(Math.max(...resets.values())).toBe(3);
      }
    }
    await dragRoundTrip(page, reference);
    await recoverOnClose(page, reference, bridge);
    await returnInterrupted(page, bridge, sessions[0].id, reference);
    expect(context.pages()).toHaveLength(before);
    expect((await bridge.state()).sessions).toEqual(sessions);
    const commands = bridge.calls.slice(start);
    expect(commands.filter(item => ['open', 'restart', 'close', 'resize'].includes(item.action))).toEqual([]);
    expect(commands.filter(item => item.action === 'input').every(item => item.id === sessions[0].id)).toBe(true);
  } catch (error) {
    bridge.report();
    await shot(page, 'failed');
    throw error;
  } finally {
    await page.close();
    await server.close();
    await bridge.close();
  }
});
