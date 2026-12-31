import { expect, type Page, type TestInfo } from '@playwright/test';

export async function openDashboard(page: Page, endpoint: string, host?: Page, blocked = true) {
  await page.route('**/src/remoteChat/sessionCipher.ts*', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/import \{ isDesktopApp \} from [^;]+;/, 'const isDesktopApp = false;');
    return route.fulfill({ response, body });
  });
  await page.routeWebSocket('wss://fixture.test/**', () => {});
  const query = '&transportVersion=2&socket=' + encodeURIComponent(endpoint);
  if (host) {
    await host.goto('/e2e/chat-harness.html?role=desktop&demo&device=computer-one'
      + '&blocked=' + blocked + query);
    await expect(host.locator('#status')).toHaveText('registered');
    await page.bringToFront();
  }
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:theme-mode', 'light');
  });
  await page.goto('/e2e/remote-gui-harness.html?ports' + query);
}

export async function checkSettingsSearch(page: Page, info: TestInfo, endpoint: string, remote: boolean) {
  await page.setViewportSize({ width: 1360, height: 860 });
  await openDashboard(page, endpoint, remote ? await page.context().newPage() : undefined);
  if (remote) {
    await page.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
    await page.getByRole('group', { name: '端口管理' }).getByRole('button', { name: '端口管理', exact: true }).click();
    const panel = page.getByRole('region', { name: '端口管理' });
    await panel.getByRole('button', { name: '选择电脑' }).click();
    await page.getByRole('button', { name: 'Office PC 在线' }).click();
    await expect(panel).toContainText('Office PC');
    await expect(panel.getByRole('table')).toBeVisible({ timeout: 25_000 });
  }
  await page.locator('.app-sidebar').getByRole('button', { name: '设置', exact: true }).click();
  const header = page.locator('.settings-topbar');
  const search = header.getByRole('searchbox');
  const links = header.getByRole('link');
  const cards = page.locator('.settings-group-cards > :visible');
  const capture = (state: string) => page.screenshot({ animations: 'disabled', caret: 'initial',
    path: info.outputPath(`desktop-${remote ? 'remote' : 'local'}-${state}.png`) });
  await expect(search).toBeVisible();
  await expect(search).toHaveCSS('font-size', '12px');
  await expect(header.locator('.eyebrow')).toHaveCount(0);
  await expect(links).toHaveCount(8);
  await expect(links.first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await capture('light');
  await links.last().click();
  await expect(page.locator('#settings-storage h2')).toBeInViewport();
  await search.fill('  外观  字号  ');
  await expect(links).toHaveText(['外观与显示']);
  await expect(cards).toHaveCount(1);
  await expect(cards.getByRole('slider')).toBeInViewport();
  await search.fill('字号');
  await capture('light-match');
  await search.press('Escape');
  await expect(links).toHaveCount(8);
  await expect(search).toBeFocused();
  await page.setViewportSize({ width: 920, height: 780 });
  await page.locator('.settings-page').getByText('暗黑', { exact: true }).click();
  await page.locator('.font-size-control input').fill('20');
  await page.locator('.font-size-control input').press('Enter');
  await expect(page.locator('.font-size-control [role="slider"]')).toHaveAttribute('aria-valuenow', '20');
  await search.fill('界面显示语言');
  await expect(cards).toHaveCount(1);
  await expect(cards.locator('h3')).toHaveText('语言');
  await search.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(search).toHaveCSS('font-size', '16px');
  await expect.poll(() => header.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await capture('dark-narrow');
  const overflow = await cards.evaluateAll(items => items.filter(item => item.scrollWidth > item.clientWidth + 1)
    .map(item => item.querySelector('h3')?.textContent));
  expect(overflow).toEqual([]);
  await links.last().click();
  const storage = page.locator('#settings-storage h2');
  await expect(storage).toBeInViewport();
  const headerBottom = await header.evaluate(el => el.getBoundingClientRect().bottom);
  expect((await storage.boundingBox())!.y).toBeGreaterThan(headerBottom);
  await search.fill('cHaTgPt');
  await expect(cards.first()).toContainText(/ChatGPT/i);
  await capture('dark-match');
  await page.locator('#chatgpt-launch-path').fill('C:/Apps/custom.exe');
  await search.fill('not-a-setting-777');
  await expect(cards).toHaveCount(0);
  await expect(page.getByText('未找到相关配置')).toBeVisible();
  await capture('dark-empty');
  await header.getByRole('button', { name: '清除搜索' }).click();
  await expect(search).toHaveValue('');
  await expect(links).toHaveCount(8);
  await expect(page.locator('#chatgpt-launch-path')).toHaveValue('C:/Apps/custom.exe');
}
