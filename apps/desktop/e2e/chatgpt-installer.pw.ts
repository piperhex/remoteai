import { expect, test, type Page } from './official-accounts-test';

const accounts = '/e2e/official-accounts-web.html';
const cdn = 'https://persistent.oaistatic.com/codex-app-prod/';
const version = '26.1201.5006.0';
const release = cdn + 'releases/' + version + '/';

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
    const manifests: string[] = [];
    page.on('request', request => {
      if (request.url().endsWith('/windows-store-update.json')) manifests.push(request.url());
    });
    await page.route(cdn + 'windows-release.json', route => route.fulfill({ json: {
      schemaVersion: 1, packageVersion: version, packages: ['arm64', 'x64'].map(architecture => ({
        architecture, downloadUrl: release + 'ChatGPT-' + architecture + '.msix',
      })),
    }, headers: { 'Access-Control-Allow-Origin': '*' } }));
    await page.route(release + '*', route => route.fulfill({ status: 200, contentType: 'application/vnd.ms-appx',
      headers: { 'Access-Control-Allow-Origin': '*' }, body: Buffer.alloc(2 * 1024 * 1024, 42) }));
    await page.goto(desktop ? '/' : accounts);
    if (desktop) await page.getByRole('button', { name: '账户管理', exact: true }).click();
    const trigger = page.getByRole('button', { name: 'ChatGPT工具', exact: true });
    const menu = page.getByRole('menu');
    const download = page.getByRole('menuitem', { name: '下载 ChatGPT', exact: true });
    await page.clock.install();
    await trigger.hover();
    // Advance beyond the dropdown's hover delay before checking the closed state.
    await page.clock.runFor(400);
    await expect(menu).toBeHidden();
    await trigger.click();
    await expect(download).toBeVisible();
    await trigger.click();
    await expect(menu).toBeHidden();
    await page.screenshot({ path: info.outputPath(scenario.mode + '-windows-menu-closed.png'), animations: 'disabled' });
    await trigger.click();
    await expect(download).toBeVisible();
    await page.mouse.click(1, 1);
    await expect(menu).toBeHidden();
    await trigger.click();
    await expect(download).toBeVisible();
    if (desktop) expect((await menu.getByRole('menuitem').allTextContents()).slice(0, 3))
      .toEqual(['启动 ChatGPT', '重启 ChatGPT', '下载 ChatGPT']);
    await download.hover();
    await expect(page.locator('.ant-dropdown:visible')).not.toHaveClass(/slide-up-(?:appear|enter|leave)/);
    await page.screenshot({ path: info.outputPath(scenario.mode + '-windows-menu.png'), animations: 'disabled' });
    const request = page.waitForRequest(release + name);
    await download.click();
    await request;
    await expect(menu).toBeHidden();
    // The isolated Web account fixture and Downloads page mount independently, as after a reload.
    await expect.poll(() => page.evaluate(async name => {
      const path = '/e2e/official-accounts-fixture.ts';
      const { downloadManager }: typeof import('./official-accounts-fixture') = await import(path);
      const task = downloadManager.snapshot().find(task => task.name === name);
      return [task?.status, task?.received];
    }, name)).toEqual(['ready', 2 * 1024 * 1024]);
    const prompt = page.getByRole('dialog');
    await expect(prompt).toContainText(name);
    // The browser saves the managed bytes so Windows can open the MSIX from the user's downloads.
    if (!desktop) {
      await page.goto(accounts + '?downloads');
      await expect(prompt).toContainText(name);
      await prompt.getByRole('button', { name: '保存到设备' }).click({ trial: true });
      await expect(prompt).not.toHaveClass(/zoom-(?:appear|enter)/);
      await page.screenshot({ path: info.outputPath('web-windows-installer-ready.png') });
      await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }));
      const saved = page.waitForEvent('download');
      await prompt.getByRole('button', { name: '保存到设备' }).click();
      expect((await saved).suggestedFilename()).toBe(name);
    } else {
      await prompt.getByRole('button', { name: /稍\s*后/ }).click();
      await page.getByRole('button', { name: '下载管理', exact: true }).click();
    }
    await expect(page.getByRole('article', { name, exact: true })).toContainText('文件已就绪');
    // These browser entry points cannot inspect packages on the viewing computer.
    expect(manifests).toHaveLength(0);
    await page.screenshot({ path: info.outputPath(scenario.mode + '-windows-downloads.png'), animations: 'disabled' });
  });
}

test('Windows updates only offer published installers and queue the confirmed version', async ({ page }, info) => {
  const current = '26.1209.2770.0';
  const target = '26.1209.4107.0';
  const name = 'ChatGPT-x64.msix';
  const url = (build: string) => cdn + 'releases/' + build + '/' + name;
  const headers = { 'Access-Control-Allow-Origin': '*' };
  let published = current;
  const requests: string[] = [];
  await setPlatform(page, 'Windows', 'x86');
  await page.route(cdn + '**', route => {
    const address = route.request().url();
    requests.push(address);
    if (address === cdn + 'windows-release.json') return route.fulfill({ headers, json: {
      schemaVersion: 1, packageVersion: published, packages: [{ architecture: 'x64', downloadUrl: url(published) }],
    } });
    if (address === url(target)) return route.fulfill({ headers, contentType: 'application/vnd.ms-appx',
      body: Buffer.alloc(2 * 1024 * 1024, 42) });
    return route.abort();
  });
  await page.goto('/?installedChatGpt=' + current);
  const update = page.getByRole('button', { name: '有可用的 ChatGPT 更新' });
  const checked = page.waitForResponse(cdn + 'windows-release.json');
  await page.getByRole('button', { name: '账户管理', exact: true }).click();
  await (await checked).finished();
  await expect(page.getByRole('columnheader', { name: '账户来源' })).toBeVisible();
  await expect(update).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('local-current.png'), animations: 'disabled' });

  published = target;
  await page.reload();
  await page.getByRole('button', { name: '账户管理', exact: true }).click();
  await update.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(current);
  await expect(dialog).toContainText(target);
  await expect(dialog).not.toHaveClass(/zoom-(?:appear|enter)/);
  await page.screenshot({ path: info.outputPath('local-update.png'), animations: 'disabled' });
  published = '26.1210.1234.0';
  await dialog.getByRole('button', { name: '下载更新' }).click();
  await expect(dialog).toContainText(name);
  await dialog.getByRole('button', { name: /稍\s*后/ }).click();
  await expect(page.getByRole('article', { name, exact: true })).toContainText('文件已就绪');
  expect(requests).toEqual([cdn + 'windows-release.json', cdn + 'windows-release.json', url(target)]);
  await page.screenshot({ path: info.outputPath('local-update-ready.png'), animations: 'disabled' });
});

test('a hosted Windows dashboard skips local package checks', async ({ page }) => {
  await page.route('**/e2e/hosted-installer-check', route => route.fulfill({ contentType: 'text/html',
    body: '<meta name="codex-switch-runtime" content="hosted">' }));
  await page.goto('/e2e/hosted-installer-check');
  expect(await page.evaluate(async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {} });
    const path = '/src/downloads/chatGptUpdate.ts';
    const { checkChatGptUpdate }: typeof import('../src/downloads/chatGptUpdate') = await import(path);
    return checkChatGptUpdate(new AbortController().signal);
  })).toBeNull();
});

test('Windows browsers with hidden architecture offer both packages', async ({ page }, info) => {
  await setPlatform(page, 'Windows');
  await page.goto(accounts);
  await page.getByRole('button', { name: 'ChatGPT工具', exact: true }).click();
  await page.getByRole('menuitem').filter({ hasText: /^下载 ChatGPT$/ }).hover();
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
    await expect(page.getByRole('button', { name: 'ChatGPT工具', exact: true })).toHaveCount(0);
  });
}
