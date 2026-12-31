import { expect, test, type Page } from '@playwright/test';
import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';

interface Completion { requestId: string; threadId: string; title: string }
async function fixture(page: Page) {
  const events = hostedEventsFixture();
  await events.route(page);
  const requests: string[] = [];
  const externalRequests: string[] = [];
  page.on('request', request => {
    if (!['http://lan-notifications.test:1511', 'http://127.0.0.1:1511'].includes(new URL(request.url()).origin)) {
      externalRequests.push(request.url());
    }
  });
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command } = route.request().postDataJSON() as { command: string };
    requests.push(command);
    let result: unknown = null;
    if (command === 'codex_gui_dictation_prepare') result = { sessionId: 'file-session' };
    else if (command === 'codex_gui_dictation_transcribe') result = { text: '音频文件已转写' };
    else expect(command).toBe('codex_gui_dictation_cancel');
    await route.fulfill({ json: { ok: true, result } });
  });
  const complete = (...items: Completion[]) => events.push(...items.map(payload => ({ name: 'codex-gui-completion', payload })));
  return { complete, requests, externalRequests, ready: () => expect.poll(() => events.stats.gui).toBe(1) };
}

for (const enlarged of [false, true]) {
  test(`HTTP completion notification ${enlarged ? 'dark enlarged narrow' : 'light default'}`, async ({ page }, info) => {
    const client = await fixture(page);
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width: enlarged ? 760 : 1280, height: 800 });
    await page.goto(`/e2e/hosted-notifications-harness.html${enlarged ? '?dark&font=20' : ''}`);
    await client.ready();
    expect(await page.evaluate(() => isSecureContext)).toBe(false);
    const event = { requestId: 'complete-1', threadId: 'exact-thread', title: '局域网客户端 · 回复完成' };
    client.complete(event, event);
    await expect(page.locator('.ant-notification-notice')).toHaveCount(1);
    await expect(page.getByText('此页面使用站内通知；系统通知需要 HTTPS。')).toBeVisible();
    await expect(page.locator('.ant-notification-notice')).toHaveCSS('opacity', '1');
    // Ant's first portal mount schedules its entrance on the next frame; wait for that finite motion.
    await page.waitForTimeout(350);
    await page.screenshot({ path: info.outputPath('hosted-http-completion.png'), animations: 'disabled' });
    const bounds = await page.locator('.ant-notification-notice').boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(enlarged ? 760 : 1280);
    await page.getByRole('button', { name: '查看会话' }).click();
    await expect(page.getByTestId('navigation')).toHaveText('exact-thread');
    client.complete(event);
    // A fresh batch acts as a delivery barrier for the preceding duplicate.
    client.complete({ ...event, requestId: 'next', title: '另一条回复完成' });
    await expect(page.getByText('另一条回复完成')).toBeVisible();
    await expect(page.locator('.ant-notification-notice')).toHaveCount(1);
    await page.locator('.ant-notification-notice-close').click();
    await expect(page.locator('.ant-notification-notice')).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(client.externalRequests).toEqual([]);
  });
}

test('HTTP dictation selects a local audio file and uploads only through the client', async ({ page }, info) => {
  const client = await fixture(page);
  await page.goto('/e2e/hosted-notifications-harness.html');
  await page.getByRole('button', { name: '语音输入', exact: true }).click();
  await expect(page.getByText('当前环境无法录音，请在桌面客户端或 HTTPS 页面使用。')).toBeVisible();
  await page.waitForTimeout(350);
  await page.screenshot({ path: info.outputPath('hosted-http-audio-file-fallback.png'), animations: 'disabled' });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '选择音频文件', exact: true }).click();
  await (await chooser).setFiles({ name: 'recording.wav', mimeType: 'audio/wav', buffer: Buffer.from('RIFF1234WAVEdata') });
  await expect(page.getByTestId('dictation')).toHaveText('音频文件已转写');
  expect(client.requests).toContain('codex_gui_dictation_transcribe');
  expect(client.externalRequests).toEqual([]);
});

test('HTTP camera offers the existing local QR image chooser', async ({ page }, info) => {
  await fixture(page);
  await page.goto('/e2e/hosted-notifications-harness.html');
  await page.getByRole('button', { name: '添加 2FA 密钥', exact: true }).click();
  await page.getByRole('button', { name: '从相机扫码', exact: true }).click();
  const camera = page.locator('.totp-camera-modal');
  await expect(camera.getByText('没有找到可用相机，也可以改用二维码图片识别。')).toBeVisible();
  await page.waitForTimeout(350);
  await page.screenshot({ path: info.outputPath('hosted-http-camera-file-fallback.png'), animations: 'disabled' });
  const chooser = page.waitForEvent('filechooser');
  await camera.getByRole('button', { name: '识别二维码', exact: true }).click();
  await (await chooser).setFiles([]);
  await expect(camera).not.toBeVisible();
});

test('secure context offers explicit opt-in and never repeats a dismissed permission request', async ({ page }, info) => {
  // The browser API is mocked only for the consent-result contract. No real site permission is granted.
  await page.addInitScript(() => {
    let calls = 0;
    Object.defineProperty(window, 'Notification', { configurable: true, value: class {
      static permission = 'default';
      static async requestPermission() { sessionStorage.setItem('permission-calls', String(++calls)); return 'default'; }
    } });
  });
  const client = await fixture(page);
  await page.goto('http://127.0.0.1:1511/e2e/hosted-notifications-harness.html');
  await client.ready(); expect(await page.evaluate(() => isSecureContext)).toBe(true);
  client.complete({ requestId: 'secure-complete', threadId: 'secure-thread', title: '回复完成' });
  const enable = page.getByRole('button', { name: '开启系统通知', exact: true });
  await expect(enable).toBeVisible();
  await page.waitForTimeout(350);
  expect(await page.evaluate(() => sessionStorage.getItem('permission-calls'))).toBeNull();
  await page.screenshot({ path: info.outputPath('secure-context-explicit-notification-opt-in.png'), animations: 'disabled' });
  await enable.click();
  expect(await page.evaluate(() => sessionStorage.getItem('permission-calls'))).toBe('1');
  await expect(enable).not.toBeVisible();
  client.complete({ requestId: 'secure-complete-next', threadId: 'secure-thread-2', title: '另一个回复已完成' });
  await expect(page.locator('.ant-notification-notice')).toHaveCount(2);
  expect(await page.evaluate(() => sessionStorage.getItem('permission-calls'))).toBe('1');
});
