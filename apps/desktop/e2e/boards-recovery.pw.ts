import { expect, test } from '@playwright/test';
import { AttachmentBroker } from './lounge-attachments-support';
import { enterDiscovery } from './mind-map-support';
import { Directory } from './replica-support';
import { back, canvasName, capture, create, draw, elements, ready, records,
  rows, start, sync, visit } from './boards-support';

test('an older server leaves the drawing on disk until the directory becomes available', async ({ page }) => {
  const cloud = new Directory();
  const requests: string[] = [];
  let upgraded = false;
  await start(page, { mode: 'web', cloud });
  await page.route('https://map.test/api/v1/boards**', route => {
    if (upgraded) return route.fallback();
    requests.push(route.request().method());
    return route.fulfill({ status: 404, json: {} });
  });

  await visit(page, 'web');
  await create(page);
  await draw(page, 'diamond');
  await expect.poll(() => elements(page)).toEqual(['diamond']);
  await sync(page);
  await expect(page.locator('.boards-notice')).toContainText('暂时无法同步');
  const before = (await records(page))[0].draft!;
  expect(before.scene).toContain('diamond');
  await visit(page, 'web');
  await rows(page).first().click();
  await ready(page);
  await expect(page.locator('.boards-notice')).toContainText('暂时无法同步');
  expect(new Set(requests)).toEqual(new Set(['GET']));
  expect(cloud.puts).toHaveLength(0);
  expect((await records(page))[0].draft).toEqual(before);
  await capture(page, 'web-light-pending');

  upgraded = true;
  await page.locator('.boards-notice').getByRole('button', { name: '重试' }).click();
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  await expect(page.locator('.boards-notice')).toHaveCount(0);
  expect((await records(page))[0].copy?.scene).toEqual(before.scene);
  expect(cloud.puts).toHaveLength(1);
  expect(cloud.puts[0]).toMatchObject({ title: canvasName, revision: 0 });
  expect(JSON.stringify(cloud.puts)).not.toMatch(/diamond|scene|salt/);
});

test('retry works when a source reconnects without opening the editor', async ({ page, browser }) => {
  const peers = new AttachmentBroker();
  const cloud = new Directory();
  await start(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page);
  await draw(page);
  await expect.poll(() => elements(page)).toEqual(['rectangle']);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  const before = (await records(page))[0].copy!;
  const writes = cloud.puts.length;
  await page.goto('about:blank');

  const mobile = await browser.newPage({ viewport: { width: 393, height: 810 }, hasTouch: true });
  try {
    await start(mobile, { mode: 'phone', cloud, peers });
    await visit(mobile, 'phone');
    await rows(mobile).first().click();
    await expect(mobile.locator('.boards-notice')).toContainText('暂时无法获取画板', { timeout: 30_000 });
    expect((await records(mobile))[0].copy).toBeUndefined();
    expect(peers.recoveryRequests).toBe(1);
    await capture(mobile, 'phone-light-missing');

    const connections = () => peers.events.filter(type => type === 'authenticate').length;
    const disconnected = connections();
    await enterDiscovery(page, 'web', 'http://127.0.0.1:15483/web/');
    await expect.poll(connections).toBeGreaterThan(disconnected);
    await expect(page.locator('.boards-page')).toHaveCount(0);
    await mobile.locator('.boards-notice').getByRole('button', { name: '重试' }).tap();
    await ready(mobile);
    await expect(mobile.locator('.boards-notice')).toHaveCount(0);
    await expect.poll(async () => (await records(mobile))[0].copy).toEqual(before);
    expect(peers.recoveryRequests).toBe(2);
    await capture(mobile, 'phone-light-retried');
    await page.close();
    await back(mobile);
    await rows(mobile).first().click();
    await ready(mobile);
    expect(await elements(mobile)).toEqual(['rectangle']);
    expect(peers.recoveryRequests).toBe(2);
    expect(cloud.puts).toHaveLength(writes);
  } finally { await mobile.close(); }
});
