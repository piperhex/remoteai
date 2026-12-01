import { expect, test, type Page } from '@playwright/test';
import { setupLounge } from './lounge-support';

async function desktopBackend(page: Page, options: { scanError?: string; cleanError?: string; scanDelay?: number } = {}) {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  let cleaned = false;
  await page.exposeFunction('cleanupInvoke', async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === 'scan_storage_cleanup') {
      if (options.scanDelay) await new Promise(resolve => setTimeout(resolve, options.scanDelay));
      if (options.scanError) throw new Error(options.scanError);
      return { scanId: 'snapshot', groups: [
      { id: 'oldCli', bytes: cleaned ? 0 : 11_500_000_000, files: cleaned ? 0 : 1024, skipped: 0 },
      { id: 'temporary', bytes: cleaned ? 0 : 91234, files: cleaned ? 0 : 63, skipped: 0 },
      { id: 'logs', bytes: 0, files: 0, skipped: 0 },
    ] }; }
    if (command === 'clean_storage_cleanup') {
      if (options.cleanError) throw new Error(options.cleanError);
      cleaned = true;
      return { freedBytes: 11_500_000_000, removedFiles: 1024, skippedFiles: 1, failedFiles: 0 }; }
    throw new Error(command);
  });
  await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: {
    invoke: (command: string, args: Record<string, unknown>) =>
      (window as unknown as { cleanupInvoke: (command: string, args: Record<string, unknown>) => Promise<unknown> })
        .cleanupInvoke(command, args),
  } }));
  return calls;
}

for (const mode of ['local', 'remote']) for (const enlarged of [false, true]) {
  test(`${mode} ${enlarged ? 'enlarged-dark-narrow' : 'default-light'} cleanup selection and result`, async ({ page }) => {
    const calls = await desktopBackend(page);
    await page.setViewportSize({ width: enlarged ? 1200 : 1440, height: enlarged ? 1050 : 900 });
    await page.addInitScript(value => localStorage.setItem('codex-switch:global-font-size', String(value)), enlarged ? 20 : 14);
    await page.goto(`/e2e/storage-cleanup-harness.html?mode=${mode}${enlarged ? '&dark' : ''}`);
    await expect(page.getByRole('button', { name: '前往清理' })).toBeVisible();
    await page.screenshot({ path: `../../.codex-tmp/cleanup-${mode}-${enlarged ? '20px-dark-narrow' : '14px-light'}-entry.png`, fullPage: true });
    await page.getByRole('button', { name: '前往清理' }).click();
    await expect(page.getByRole('heading', { name: '垃圾清理' })).toBeVisible();
    await expect(page.getByText('此电脑', { exact: true })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: '旧 Codex 运行版本' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: '过期诊断日志' })).toBeDisabled();
    expect(calls).toHaveLength(1);
    expect(await page.locator('.storage-cleanup').evaluate(element => getComputedStyle(element).fontSize))
      .toBe(enlarged ? '16px' : '12px');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `../../.codex-tmp/cleanup-${mode}-${enlarged ? '20px-dark-narrow' : '14px-light'}-scan.png`, fullPage: true });
    const temporary = page.getByRole('checkbox', { name: '过期临时文件' });
    await page.getByText('过期临时文件', { exact: true }).click();
    await expect(temporary).not.toBeChecked();
    await temporary.focus();
    await temporary.press('Space');
    await expect(temporary).toBeChecked();
    await temporary.press('Space');
    await expect(temporary).not.toBeChecked();
    await page.getByRole('button', { name: '清理所选', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCSS('opacity', '1');
    await expect(page.getByRole('dialog')).toHaveCSS('transform', 'none');
    await page.screenshot({ path: `../../.codex-tmp/cleanup-${mode}-${enlarged ? '20px-dark-narrow' : '14px-light'}-confirm.png`, fullPage: true });
    expect(calls).toHaveLength(1);
    await page.getByRole('button', { name: /^取\s*消$/ }).click();
    expect(calls).toHaveLength(1);
    await page.getByRole('button', { name: '清理所选', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '清理所选', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('已清理 1024 个文件');
    expect(calls[1].args).toEqual({ request: { scanId: 'snapshot', categories: ['oldCli'] } });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.screenshot({ path: `../../.codex-tmp/cleanup-${mode}-${enlarged ? '20px-dark-narrow' : '14px-light'}-result.png`, fullPage: true });
    await page.getByRole('button', { name: '重新扫描' }).click();
    await expect(page.getByText('暂时没有可清理的数据。')).toBeVisible();
    await expect(page.getByRole('button', { name: '清理所选', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '返回设置' }).click();
    await expect(page.getByRole('button', { name: '前往清理' })).toBeVisible();
  });
}

for (const enlarged of [false, true]) test(`web ${enlarged ? 'enlarged narrow dark' : 'default'} real cache cleanup`, async ({ page }) => {
  await setupLounge(page, true);
  await page.setViewportSize({ width: enlarged ? 1024 : 1440, height: 1000 });
  await page.addInitScript(enlarged => {
    localStorage.setItem('codex-switch:global-font-size', enlarged ? '20' : '14');
    localStorage.setItem('codex-switch.web.theme.v1', enlarged ? 'dark' : 'light');
    localStorage.setItem('cleanup-preserved-preference', 'keep');
  }, enlarged);
  await page.goto('http://127.0.0.1:1549/web/');
  await page.evaluate(async () => {
    const cache = await caches.open('remoteai-browser-home-packages');
    await cache.put('/cleanup-fixture', new Response(new Uint8Array(2 * 1024 * 1024)));
    await (await caches.open('unrelated-user-cache')).put('/keep', new Response('keep'));
  });
  await page.locator('.desktop-sidebar').getByText('设置', { exact: true }).click();
  await expect(page.getByText('垃圾清理', { exact: true })).toBeVisible();
  await expect(page.locator('.adm-toast-main')).toHaveCount(0);
  await page.screenshot({ path: `../../.codex-tmp/cleanup-web-${enlarged ? '20px-dark-narrow' : '14px-light'}-entry.png`, fullPage: true });
  await page.getByText('垃圾清理', { exact: true }).click();
  await expect(page.getByText('当前浏览器', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '浏览器主页缓存' })).toBeChecked();
  await expect(page.getByRole('button', { name: '清理所选', exact: true })).toBeEnabled();
  await expect(page.locator('.adm-toast-main')).toHaveCount(0);
  expect(await page.locator('.storage-cleanup').evaluate(element => getComputedStyle(element).fontSize))
    .toBe(enlarged ? '20px' : '14px');
  const primaryColor = await page.locator('.storage-cleanup').evaluate(element => {
    const style = document.createElement('span').style;
    style.color = getComputedStyle(element).getPropertyValue('--cleanup-accent');
    return style.color;
  });
  await expect(page.getByRole('button', { name: '清理所选', exact: true }))
    .toHaveCSS('background-color', primaryColor);
  await page.screenshot({ path: `../../.codex-tmp/cleanup-web-${enlarged ? '20px-dark-narrow' : '14px-light'}-scan.png`, fullPage: true });
  await page.getByRole('button', { name: '清理所选', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCSS('opacity', '1');
  await expect(page.getByRole('dialog')).toHaveCSS('transform', 'none');
  await page.screenshot({ path: `../../.codex-tmp/cleanup-web-${enlarged ? '20px-dark-narrow' : '14px-light'}-confirm.png`, fullPage: true, animations: 'disabled' });
  await page.getByRole('dialog').getByRole('button', { name: '清理所选', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('释放 2 MB');
  expect(await page.evaluate(async () => ({
    remaining: (await (await caches.open('remoteai-browser-home-packages')).keys()).length,
    other: await (await (await caches.open('unrelated-user-cache')).match('/keep'))?.text(),
    preference: localStorage.getItem('cleanup-preserved-preference'),
  }))).toEqual({ remaining: 0, other: 'keep', preference: 'keep' });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.screenshot({ path: `../../.codex-tmp/cleanup-web-${enlarged ? '20px-dark-narrow' : '14px-light'}-result.png`, fullPage: true });
});

test('scan is single-flight and expired cleanup requires a new scan', async ({ page }) => {
  const calls = await desktopBackend(page, { scanDelay: 800, cleanError: 'client.cleanup.expired' });
  await page.goto('/e2e/storage-cleanup-harness.html?mode=local');
  await page.getByRole('button', { name: '前往清理' }).click();
  await expect(page.getByRole('button', { name: '重新扫描' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '返回设置' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '清理所选', exact: true })).toBeEnabled();
  expect(calls).toHaveLength(1);
  await page.getByRole('button', { name: '清理所选', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '清理所选', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('扫描结果已失效');
  await expect(page.getByRole('button', { name: '清理所选', exact: true })).toBeDisabled();
  expect(calls.filter(call => call.command === 'clean_storage_cleanup')).toHaveLength(1);
  await page.screenshot({ path: '../../.codex-tmp/cleanup-local-error.png', fullPage: true });
});

test('scan failure does not expose backend paths or enable deletion', async ({ page }) => {
  await desktopBackend(page, { scanError: 'C:\\private\\account.json: denied' });
  await page.goto('/e2e/storage-cleanup-harness.html?mode=local');
  await page.getByRole('button', { name: '前往清理' }).click();
  await expect(page.getByRole('alert')).toContainText('暂时无法完成操作');
  await expect(page.locator('body')).not.toContainText('account.json');
  await expect(page.getByRole('button', { name: '清理所选', exact: true })).toBeDisabled();
});

test('cleanup translations remain available offline in every released language', async ({ page }) => {
  await desktopBackend(page);
  await page.goto('/e2e/storage-cleanup-harness.html?mode=local');
  await page.getByRole('button', { name: '前往清理' }).click();
  await expect(page.locator('.cleanup-groups')).toBeVisible();
  await page.context().setOffline(true);
  for (const language of ['en', 'ja', 'ru', 'zh']) {
    await page.evaluate(value => (window as unknown as { cleanupLanguage: (value: string) => void }).cleanupLanguage(value), language);
    await expect(page.locator('.storage-cleanup')).not.toContainText('client.cleanup.');
  }
});
