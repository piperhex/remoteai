import { expect, test } from '@playwright/test';
import { mockDiscoverySshStore } from '../../web/e2e/discovery-ssh-store';

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode} prepares X11 from the SSH toolbar and can retry a failed check`, async ({ page }, info) => {
    const store = await mockDiscoverySshStore(page, [{ id: 'dev', name: '开发服务器', host: 'dev.example.test',
      username: 'dev', port: 22, auth: 'password', revision: 1 }]);
    const requests: unknown[] = [];
    let finish!: () => void;
    await page.route('http://127.0.0.1:1498/rpc', async route => {
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) {
        await new Promise<void>(resolve => { finish = resolve; });
        await route.fulfill({ json: { error: 'client.ssh.x11StartFailed' } });
      } else await route.fulfill({ json: { data: null } });
    });
    await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: {} }));
    await page.setViewportSize({ width: mode === 'remote' ? 900 : 1280, height: 760 });
    await page.goto(`/e2e/ssh-harness.html?workspace&cloud=1&mode=${mode}${mode === 'remote' ? '&dark' : ''}`);
    await page.locator('.sidebar-tabs').getByRole('button', { name: 'SSH', exact: true }).click();
    const header = page.getByRole('region', { name: 'SSH', exact: true }).locator('header').first();
    const manage = header.getByRole('button', { name: '管理 SSH 连接' });
    const setup = header.getByRole('button', { name: '安装 X11' });
    await expect(manage.locator('+ button')).toHaveText('安装 X11');
    await expect(setup).toHaveAttribute('title', mode === 'local' ? 'Studio PC' : 'Workstation');
    await expect(page.getByText('开发服务器', { exact: true }).first()).toBeVisible();
    const capture = (state: string) => page.screenshot({ path: info.outputPath(`${mode}-${state}.png`),
      animations: 'disabled' });
    await capture('idle');
    await setup.click();
    await expect(header.getByRole('button', { name: '正在准备 X 服务…' })).toBeDisabled();
    await expect.poll(() => requests.length).toBe(1);
    await capture('pending');
    finish();
    const error = page.getByRole('alert').filter({ hasText: 'X 服务未能启动' });
    await expect(error).toBeInViewport();
    const popup = page.locator('.ant-popover').filter({ has: error });
    await expect(popup).not.toHaveClass(/-(?:appear|enter|leave)(?:\s|$|-)/);
    await expect(popup).toHaveCSS('opacity', '1');
    expect((await error.boundingBox())!.width).toBeLessThanOrEqual(400);
    await capture('error');
    await setup.click();
    const ready = header.getByRole('button', { name: 'X11 已就绪' });
    await expect(ready).toBeEnabled();
    await expect(error).toBeHidden();
    await capture('ready');
    await ready.click();
    await expect.poll(() => requests.length).toBe(3);
    await expect(ready).toBeEnabled();
    expect(requests).toEqual(Array(3).fill({ type: 'ensureX11', options: {} }));
    expect(store.writes).toHaveLength(0);
  });
}
