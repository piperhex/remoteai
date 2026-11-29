import { expect, test, type Page } from '@playwright/test';
import { setupLounge } from './lounge-support';

test.use({ actionTimeout: 15_000 });

declare global {
  interface Window { loungeAudio: { duration: number; peak: number }[] }
}

async function observeAudio(page: Page) {
  await page.addInitScript(() => {
    window.loungeAudio = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      const data = this.buffer?.getChannelData(0) ?? [];
      let peak = 0;
      for (const sample of data) peak = Math.max(peak, Math.abs(sample));
      window.loungeAudio.push({ duration: args[2] ?? this.buffer?.duration ?? 0, peak });
      return start.apply(this, args);
    };
  });
}

async function settings(page: Page) {
  await page.getByRole('button', { name: '我的账号', exact: true }).click();
  await page.getByRole('menuitem', { name: '私聊提示音', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '私聊提示音', exact: true });
  await expect(dialog.getByRole('switch')).toBeEnabled();
  return dialog;
}

function wav(seconds: number) {
  const rate = 8000;
  const data = Buffer.alloc(44 + rate * seconds * 2);
  data.write('RIFF', 0); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(data.length - 44, 40);
  for (let sample = 0; sample < rate * seconds; sample++) {
    data.writeInt16LE(Math.round(2000 * Math.sin(2 * Math.PI * 440 * sample / rate)), 44 + sample * 2);
  }
  return data;
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode}: private sounds obey mute, persist locally and play custom audio`, async ({ page, browser }) => {
    test.setTimeout(150_000);
    const web = mode === 'web';
    const route = web ? 'http://127.0.0.1:1486/web/' : `/e2e/lounge-harness.html?mode=${mode}`;
    await observeAudio(page);
    const relay = await setupLounge(page, web);
    await page.goto(route); await relay.ready();
    await page.getByRole('button', { name: '在线交流', exact: true }).click();
    let dialog = await settings(page);
    await expect(dialog.getByRole('switch')).toBeChecked();
    for (const label of ['清脆', '铃声', '气泡']) {
      await dialog.locator('.ant-select-selector').click();
      await page.locator('.ant-select-dropdown').getByText(label, { exact: true }).click();
      await expect(dialog.getByRole('button', { name: '试听' })).toBeEnabled();
      await dialog.getByRole('button', { name: '试听' }).click();
    }
    await expect.poll(() => page.evaluate(() => window.loungeAudio.length)).toBe(3);
    expect(await page.evaluate(() => window.loungeAudio.every(value => value.peak > 0.1))).toBe(true);
    await expect(page.locator('.ant-select-dropdown')).toBeHidden();
    await page.screenshot({ path: `../../.codex-tmp/lounge-sound/${mode}-settings.png`, animations: 'disabled' });
    await dialog.locator('.ant-modal-close').click();
    const played = () => page.evaluate(() => window.loungeAudio.length);
    relay.private('sound enabled');
    await expect.poll(played).toBe(4);
    relay.private('burst one'); relay.private('burst two'); relay.push('group stays silent');
    const badge = page.locator('.lounge-person').filter({ hasText: 'bob' }).locator('.lounge-avatar-unread');
    await expect(badge).toHaveText('3');
    expect(await played()).toBe(4);
    await page.waitForTimeout(1100);
    relay.notifications.update('bob', true); relay.private('muted');
    await expect(badge).toHaveText('4');
    expect(await played()).toBe(4);
    relay.notifications.update('bob', false);
    await page.locator('.lounge-people').getByRole('button', { name: '与 bob 私聊', exact: true }).click();
    relay.private('reading this chat');
    await expect(page.locator('.lounge-conversation')).toContainText('reading this chat');
    expect(await played()).toBe(4);
    await page.locator('.lounge-person').filter({ hasText: '群聊' }).click();
    dialog = await settings(page);
    await dialog.getByRole('switch').click();
    await expect(dialog.getByRole('switch')).not.toBeChecked();
    await dialog.locator('.ant-modal-close').click();
    relay.private('sound disabled');
    await expect(badge).toHaveText('1');
    expect(await played()).toBe(4);
    dialog = await settings(page);
    await dialog.locator('input[type=file]').setInputFiles({ name: 'my-private-sound.wav',
      mimeType: 'audio/wav', buffer: wav(7) });
    await expect(dialog.getByText('my-private-sound.wav', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '试听' }).click();
    await expect.poll(played).toBe(5);
    expect(await page.evaluate(() => window.loungeAudio.at(-1)?.duration)).toBe(5);
    await dialog.locator('input[type=file]').setInputFiles({ name: 'broken.wav',
      mimeType: 'audio/wav', buffer: Buffer.from('invalid audio') });
    await expect(dialog.getByRole('alert')).toContainText('无法播放这个文件');
    await expect(dialog.getByText('my-private-sound.wav', { exact: true })).toBeVisible();
    await dialog.getByRole('switch').click();
    await expect(dialog.getByRole('switch')).toBeChecked();
    await page.screenshot({ path: `../../.codex-tmp/lounge-sound/${mode}-custom.png`, animations: 'disabled' });
    await page.reload(); await relay.ready();
    await page.getByRole('button', { name: '在线交流', exact: true }).click();
    dialog = await settings(page);
    await expect(dialog.getByRole('switch')).toBeChecked();
    await expect(dialog.getByText('my-private-sound.wav', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '试听' }).click();
    await expect.poll(played).toBe(1);
    expect(await page.evaluate(() => window.loungeAudio.at(-1)?.duration)).toBe(5);
    // A second device/browser profile starts with the default and never receives the local audio.
    const other = await browser.newContext({ baseURL: 'http://127.0.0.1:1487' });
    try {
      const second = await other.newPage(); const secondRelay = await setupLounge(second, web);
      await second.goto(route); await secondRelay.ready();
      await second.getByRole('button', { name: '在线交流', exact: true }).click();
      const defaults = await settings(second);
      await expect(defaults.getByRole('switch')).toBeChecked();
      await expect(defaults.getByText('my-private-sound.wav', { exact: true })).toHaveCount(0);
      await expect(defaults.locator('.ant-select-selection-item')).toHaveText('清脆');
    } finally { await other.close(); }
    await dialog.getByRole('button', { name: '移除音频', exact: true }).click();
    await expect(dialog.getByText('my-private-sound.wav', { exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: web ? 960 : 720, height: 780 });
    await page.evaluate(web => {
      localStorage.setItem('codex-switch:global-font-size', '20');
      window.dispatchEvent(new Event('codex-switch:gui-appearance-changed'));
      if (web) window.dispatchEvent(new StorageEvent('storage', {
        key: 'codex-switch.web.theme.v1', newValue: 'dark',
      }));
      else window.loungeFixture.setTheme('dark');
    }, web);
    await expect(dialog.locator('.ant-select-selection-item')).toHaveCSS('font-size', web ? '20px' : '16px');
    await page.screenshot({ path: `../../.codex-tmp/lounge-sound/${mode}-narrow-enlarged.png`,
      animations: 'disabled' });
  });
}
