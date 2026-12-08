import { expect, test, type Page } from '@playwright/test';

const accounts = '/e2e/official-accounts-web.html';
const cdn = 'https://persistent.oaistatic.com/codex-app-prod/';

async function setPlatform(page: Page, platform: string, arch?: string) {
  await page.addInitScript(({ platform, arch }) => {
    localStorage.setItem('codex-switch:language', 'zh');
    Object.defineProperty(navigator, 'platform', { value: platform });
    Object.defineProperty(navigator, 'userAgent', { value: platform === 'Windows'
      ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/138.0.0.0' : platform });
    Object.defineProperty(navigator, 'userAgentData', { value: { platform,
      getHighEntropyValues: async () => ({ architecture: arch, bitness: '64' }) } });
  }, { platform, arch });
}

for (const scenario of [
  { mode: 'desktop', cpu: 'x86', arch: 'x64' },
  { mode: 'web', cpu: 'arm', arch: 'arm64' },
]) {
  test(`ChatGPT installer enters Downloads on ${scenario.mode} Windows ${scenario.arch}`, async ({ page }, info) => {
    const desktop = scenario.mode === 'desktop';
    const name = `ChatGPT-${scenario.arch}.msix`;
    await setPlatform(page, 'Windows', scenario.cpu);
    await page.route(cdn + '*', route => route.fulfill({ status: 200, contentType: 'application/vnd.ms-appx',
      headers: { 'Access-Control-Allow-Origin': '*' }, body: Buffer.alloc(2 * 1024 * 1024, 42) }));
    await page.goto(desktop ? '/' : accounts);
    if (desktop) await page.getByRole('button', { name: '账户管理', exact: true }).click();
    await page.getByRole('button', { name: 'ChatGPT', exact: true }).hover();
    const download = page.getByRole('menuitem', { name: /下载.*ChatGPT/ });
    await expect(download).toBeVisible();
    if (desktop) await expect(page.getByRole('menuitem')).toHaveText(['启动 ChatGPT', '重启 ChatGPT', /下载.*ChatGPT/]);
    await download.hover();
    await expect(page.locator('.ant-dropdown:visible')).not.toHaveClass(/slide-up-(?:appear|enter|leave)/);
    await page.screenshot({ path: info.outputPath(scenario.mode + '-windows-menu.png'), animations: 'disabled' });
    const request = page.waitForRequest(cdn + name);
    await download.click();
    await request;
    // The isolated Web account fixture and Downloads page mount independently, as after a reload.
    await expect.poll(() => page.evaluate(async name => {
      const path = '/e2e/official-accounts-fixture.ts';
      const { downloadManager }: typeof import('./official-accounts-fixture') = await import(path);
      const task = downloadManager.snapshot().find(task => task.name === name);
      return [task?.status, task?.received];
    }, name)).toEqual(['ready', 2 * 1024 * 1024]);
    if (desktop) await page.getByRole('button', { name: '下载管理', exact: true }).click();
    else await page.goto(accounts + '?downloads');
    await expect(page.getByRole('article', { name, exact: true })).toContainText('文件已就绪');
    await page.screenshot({ path: info.outputPath(scenario.mode + '-windows-downloads.png'), animations: 'disabled' });
  });
}

test('Windows browsers with hidden architecture offer both packages', async ({ page }, info) => {
  await setPlatform(page, 'Windows');
  await page.goto(accounts);
  await page.getByRole('button', { name: 'ChatGPT', exact: true }).hover();
  await page.getByRole('menuitem', { name: /下载.*ChatGPT/ }).hover();
  await expect(page.getByRole('menuitem', { name: 'x64', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'ARM64', exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'ARM64', exact: true }).hover();
  await page.screenshot({ path: info.outputPath('web-windows-choose-architecture.png'), animations: 'disabled' });
});

for (const platform of ['macOS', 'Windows phone layout']) {
  test(`Web account toolbar hides the installer on ${platform}`, async ({ page }) => {
    const phone = platform === 'Windows phone layout';
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await setPlatform(page, phone ? 'Windows' : 'macOS', 'x86');
    await page.goto(accounts);
    await expect(page.locator('.official-account-add').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'ChatGPT', exact: true })).toHaveCount(0);
  });
}
