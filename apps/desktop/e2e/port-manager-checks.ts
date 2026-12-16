import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';

export async function portCapture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
}

async function checkProcessRows(panel: Locator, capture: (state: string) => Promise<void>) {
  const table = panel.getByRole('table', { name: '端口管理' });
  const rows = table.locator('tbody tr');
  await expect(table.getByRole('columnheader', { name: '端口', exact: true })).toBeVisible({ timeout: 25_000 });
  await expect(table.getByRole('columnheader', { name: '进程名', exact: true })).toBeVisible();
  await expect(table.locator('[aria-expanded], [aria-level]')).toHaveCount(0);
  await expect(table.getByText('仅查看', { exact: true })).toBeVisible();
  await expect(panel.getByText('端口数 17')).toBeVisible();
  await expect(rows).toHaveCount(19);
  await expect(table.getByText('node.exe', { exact: true })).toHaveCount(2);
  const node = rows.filter({ hasText: 'node.exe' }).filter({ hasText: '::1' });
  await expect(node.getByRole('cell', { name: '3000', exact: true })).toBeVisible();
  await expect(node).toContainText('127.0.0.1');
  await expect(node).toContainText('TCP');
  const dual = rows.filter({ hasText: 'dev-server.exe' });
  await expect(dual).toHaveCount(2);
  await expect(dual.locator('[data-protocol]')).toHaveText(['TCP', 'UDP']);
  await expect(dual.getByRole('cell', { name: '8080', exact: true })).toHaveCount(2);
  await expect.poll(() => table.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await capture('list');
  await table.locator('..').hover();
  await panel.page().mouse.wheel(0, 5000);
  await expect(table.getByRole('cell', { name: '65535', exact: true })).toBeInViewport();
  const lastAction = table.getByRole('button', { name: '结束 worker.exe（PID 25916）', exact: true });
  await lastAction.click({ trial: true });
  await capture('last');
  await panel.getByText('UDP', { exact: true }).first().click();
  await expect(rows).toHaveCount(4);
  await expect(table.getByText('node.exe', { exact: true })).toHaveCount(0);
  await capture('udp');
  await panel.getByText('全部', { exact: true }).first().click();
}

/** The same keyboard, process and confirmation contracts must hold on every browser surface. */
export async function checkPortList(page: Page, info: TestInfo, mode: string) {
  const capture = (state: string) => portCapture(page, info, mode + '-' + state);
  const panel = page.getByRole('region', { name: '端口管理', exact: true });
  await checkProcessRows(panel, capture);
  const table = panel.getByRole('table', { name: '端口管理' });
  const scroll = table.locator('..');
  const end = panel.getByRole('button', { name: '结束 node.exe（PID 9452）', exact: true });
  const search = panel.getByRole('textbox', { name: /搜索端口/ });
  await search.fill('3000');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect.poll(() => scroll.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await capture('search');
  await end.click();
  const dialog = page.getByRole('dialog', { name: '结束进程？' });
  const host = await panel.getByRole('button', { name: '选择电脑' }).getAttribute('title');
  expect(host).toBeTruthy();
  await expect(dialog).toContainText(host!);
  await expect(dialog).toContainText('端口 3000');
  await expect(dialog).toContainText('node.exe（PID 9452）');
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toHaveClass(/zoom-(enter|appear)/);
  await expect(dialog).toHaveCSS('opacity', '1');
  await capture('confirm');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(end).toBeVisible();
  await end.click();
  await dialog.getByRole('button', { name: '结束进程', exact: true }).click();
  await expect(panel.getByText('已结束 node.exe（PID 9452）')).toBeVisible();
  await expect(end).toHaveCount(0);
  await expect(table.getByText('relay.exe', { exact: true })).toBeVisible();
  await capture('ended');
  await search.fill('9452');
  await expect(panel.getByText('没有符合条件的端口或进程')).toBeVisible();
  await capture('no-match');
  await search.clear();
  await panel.getByRole('button', { name: '刷新端口列表' }).click();
  await expect(panel.getByText('端口数 16')).toBeVisible();
  await expect(table.getByText('node.exe', { exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: '返回发现' }).click();
  await expect(panel).toBeHidden();
}
