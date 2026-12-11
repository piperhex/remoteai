import { expect, test, type Page } from '@playwright/test';

const current = 'D:\\RemoteAI';
const target = 'E:\\RemoteAI';
const previous = 'C:\\Users\\Demo\\AppData\\Roaming\\dev.codex.switch';

async function desktop(page: Page) {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  await page.exposeFunction('homeInvoke', (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    switch (command) {
      case 'remoteai_home_location': return { current, history: [{ id: 'old', path: previous }], failed: false };
      case 'plugin:dialog|open': return target;
      case 'scan_storage_cleanup': return { scanId: 'scan', groups: [
        { id: 'temporary', bytes: 128, files: 1, skipped: 0 },
      ] };
      default: return null;
    }
  });
  await page.addInitScript(() => {
    const invoke = (window as unknown as { homeInvoke: (name: string, args: unknown) => Promise<unknown> }).homeInvoke;
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } });
  });
  return calls;
}

for (const mode of ['local', 'remote']) for (const enlarged of [false, true]) {
  test(`RemoteAI Home ${mode} ${enlarged ? 'dark enlarged' : 'light default'}`, async ({ page }) => {
    const calls = await desktop(page);
    await page.setViewportSize({ width: enlarged ? 1200 : 1440, height: 900 });
    await page.addInitScript(size => localStorage.setItem('codex-switch:global-font-size', size), enlarged ? '20' : '14');
    await page.goto(`/e2e/storage-cleanup-harness.html?home&mode=${mode}${enlarged ? '&dark' : ''}`);
    const path = (state: string) =>
      `../../.artifacts/remoteai-home/${mode}-${enlarged ? 'dark-20' : 'light-14'}-${state}.png`;
    const card = page.locator('.settings-card').filter({ has: page.getByRole('heading', { name: 'RemoteAI Home' }) });
    await expect(card.locator('code')).toHaveText(current);
    await card.screenshot({ path: path('settings') });
    await card.getByRole('button', { name: '打开文件夹' }).click();
    expect(calls.at(-1)?.args).toEqual({ target: 'remoteAiHome' });
    await card.getByRole('button', { name: '更改文件夹' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(target);
    await expect(dialog.getByRole('radio', { name: '复制现有数据' })).toBeChecked();
    await dialog.screenshot({ path: path('migration'), animations: 'disabled' });
    await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
    expect(calls.some(call => call.command === 'migrate_remoteai_home')).toBe(false);
    await card.getByRole('button', { name: '更改文件夹' }).click();
    if (enlarged) await dialog.getByText('从空目录开始').click();
    await dialog.getByRole('button', { name: '确认并重启' }).click();
    await expect.poll(() => calls.filter(call => call.command === 'migrate_remoteai_home').map(call => call.args))
      .toEqual([{ target, copy: !enlarged }]);
    await page.reload();
    await page.getByRole('button', { name: '前往清理' }).click();
    const history = page.locator('.ant-card').filter({ hasText: '历史数据目录' });
    await expect(history).toContainText(previous);
    await history.screenshot({ path: path('history') });
    await history.getByRole('button').click();
    await expect(dialog).toContainText(previous);
    await dialog.screenshot({ path: path('cleanup'), animations: 'disabled' });
    await dialog.getByRole('button', { name: /^取\s*消$/ }).click();
    expect(calls.some(call => call.command === 'clean_previous_remoteai_home')).toBe(false);
    await history.getByRole('button').click();
    await dialog.getByRole('button', { name: /^清\s*理$/ }).click();
    await expect(history.getByRole('alert')).toContainText('旧数据已清理');
    expect(calls.filter(call => call.command === 'clean_previous_remoteai_home').map(call => call.args))
      .toEqual([{ id: 'old' }]);
  });
}
