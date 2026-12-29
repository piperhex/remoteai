import { expect, test, type Page } from '@playwright/test';
import { AttachmentBroker } from './lounge-attachments-support';
import { hostedImageViewer } from './lounge-image-hosted';
import { setupLounge } from './lounge-support';
import type {} from './lounge-harness';

test.use({ timezoneId: 'Asia/Shanghai' });

async function openThread(page: Page, mode: string) {
  if (mode === 'remote') {
    const relay = await hostedImageViewer(page, new AttachmentBroker(), false);
    await page.getByRole('button', { name: /群聊$/ }).filter({ visible: true }).click();
    return relay;
  }
  const web = mode === 'web';
  const relay = await setupLounge(page, web);
  await page.goto(web ? 'http://127.0.0.1:1486/web/' : '/e2e/lounge-harness.html?mode=local&dark');
  await relay.ready();
  await page.getByRole('button', { name: '在线交流', exact: true }).click();
  return relay;
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode}: lounge time markers follow the local calendar and update at midnight`, async ({ page }) => {
    await page.setViewportSize({ width: mode === 'remote' ? 980 : 1280, height: 1040 });
    await page.clock.install({ time: new Date('2026-01-02T23:58:00+08:00') });
    const relay = await openThread(page, mode);
    const messages = [
      ['2025-12-28T09:22:00Z', 'bob', '我把周末的照片整理好了。'],
      ['2025-12-29T00:05:00Z', 'alice', '发到群里吧，大家一起挑几张。'],
      ['2026-01-01T15:59:00Z', 'bob', '相册建好了，链接也发过去了。'],
      ['2026-01-01T16:01:00Z', 'alice', '收到了，谢谢！'],
      ['2026-01-02T09:22:00Z', 'bob', '我也把合照放进去了。'],
    ];
    for (const [sentAt, id, text] of messages) {
      relay.frame({ type: 'message', id: crypto.randomUUID(), text, images: [], sentAt,
        sender: { id, account: `${id}@example.test` } });
    }
    const labels = page.locator('.lounge-time time');
    const older = ['2025/12/28 05:22 PM', '星期一 08:05 AM'];
    await expect(labels).toHaveText([...older, '昨天 11:59 PM', '12:01 AM', '05:22 PM']);
    await expect(labels.last()).toHaveAttribute('datetime', messages[4][0]);
    await expect(labels.first()).toBeInViewport();
    await expect(labels.last()).toBeInViewport();
    if (mode === 'web') await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
    const path = `../../.codex-tmp/lounge-time-${mode}`;
    await page.screenshot({ path: `${path}.png`, animations: 'disabled' });
    // Let heartbeats run normally so a reconnect cannot cause the midnight re-render.
    await page.clock.runFor(120_000);
    await expect(labels).toHaveText([...older, '星期四 11:59 PM', '昨天 12:01 AM', '昨天 05:22 PM']);
    await expect(page.locator('.lounge-connection.is-connected')).toBeVisible();
    await page.screenshot({ path: `${path}-midnight.png`, animations: 'disabled' });
    if (mode === 'local') {
      await page.context().setOffline(true);
      await page.evaluate(() => window.loungeFixture.setLanguage('en'));
      await expect(labels).toHaveText(['2025/12/28 05:22 PM', 'Monday 08:05 AM', 'Thursday 11:59 PM',
        'yesterday 12:01 AM', 'yesterday 05:22 PM']);
    }
  });

  test(`${mode}: private messages separate Sunday from Monday even a minute apart`, async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 960 });
    await page.addInitScript(() => localStorage.setItem('codex-switch:global-font-size', '18'));
    await page.clock.setFixedTime(new Date('2026-01-05T00:04:00+08:00'));
    const relay = await openThread(page, mode);
    const messages = [
      ['2026-01-03T09:22:00Z', '周一一起去看展吗？'],
      ['2026-01-04T15:59:00Z', '票已经订好了。'],
      ['2026-01-04T16:00:00Z', '上午十点，在南门见。'],
      ['2026-01-04T16:03:00Z', '记得带上相机！'],
    ];
    for (const [sentAt, text] of messages) {
      relay.frame({ type: 'message', id: crypto.randomUUID(), sentAt, text, images: [],
        sender: { id: 'lin', account: 'lin@example.test' },
        recipient: { id: 'alice', account: 'alice@example.test' } });
    }
    await page.getByRole('button', { name: '与 lin 私聊', exact: true }).filter({ visible: true }).click();
    await expect(page.locator('.lounge-conversation .lounge-message')).toHaveCount(messages.length);
    const labels = page.locator('.lounge-time time');
    await expect(labels).toHaveText(['2026/01/03 05:22 PM', '昨天 11:59 PM', '12:00 AM']);
    await expect(labels.first()).toBeInViewport();
    expect(await labels.evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
    if (mode === 'web') await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
    await page.screenshot({ path: `../../.codex-tmp/lounge-time-${mode}-private.png`, animations: 'disabled' });
  });
}
