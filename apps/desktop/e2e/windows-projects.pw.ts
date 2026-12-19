import { expect, test, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { localBackend, nativeShell } from './cli-gui-support';
import { longPress } from './project-browser-touch';
import type { ChatController } from '../../../shared/remote-chat/client/controller';

const normal = 'F:\\projects\\remoteai';
const extended = '\\\\?\\' + normal;
const rows = [
  { id: 'a', name: '检查项目目录', cwd: extended, preview: '', updatedAt: 4 },
  { id: 'b', name: '整理会话记录', cwd: normal, preview: '', updatedAt: 3 },
  { id: 'c', name: '核对发布说明', cwd: extended, preview: '', updatedAt: 2 },
  { id: 'd', name: '更新使用文档', cwd: 'F:\\projects\\docs', preview: '', updatedAt: 1 },
];

async function serveWindowsProjects(page: Page, collapsed: boolean) {
  await localBackend(page, false, { codexReady: true, threads: rows });
  await page.addInitScript(({ cwd, path, collapsed }) => {
    localStorage.setItem('codex-switch:gui', JSON.stringify({ cwd, projects: [cwd, path],
      pinnedProjects: ['f:/Projects/RemoteAI/'] }));
    if (collapsed && !localStorage.getItem('codex-switch:gui-thread-groups')) {
      localStorage.setItem('codex-switch:gui-thread-groups', JSON.stringify({ collapsed: ['recent:project:' + cwd] }));
    }
  }, { cwd: extended, path: normal, collapsed });
  await page.route('**/__codex_switch__/api/invoke', async (route, request) => {
    const { command, args } = request.postDataJSON();
    const body = args?.request;
    if (command !== 'codex_gui_request') return route.fallback();
    if (body.operation === 'projectThreadIndex') {
      const data = rows.map(({ id, cwd, updatedAt }) => ({ id, cwd, updatedAt }));
      return route.fulfill({ json: { ok: true, result: { data } } });
    }
    if (body.operation === 'groupThreadSummaries') {
      const data = rows.filter(row => body.threadIds.includes(row.id));
      return route.fulfill({ json: { ok: true, result: { data } } });
    }
    return route.fallback();
  });
}

async function checkPinMenu(page: Page, toggle: Locator) {
  const unpin = page.getByRole('menuitem', { name: '取消置顶' });
  await toggle.click({ button: 'right' });
  await expect(unpin).toBeVisible();
  const actions = await page.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await expect(unpin).toBeHidden();
  await longPress(page, toggle, '');
  await expect(unpin).toBeVisible();
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(actions);
  await page.keyboard.press('Escape');
  await expect(unpin).toBeHidden();
}

test.use({ hasTouch: true });
for (const mode of ['local', 'remote', 'web', 'web-mobile']) {
  test(mode + ' combines Windows project aliases in the sidebar and chooser', async ({ page }) => {
    const mobile = mode === 'web-mobile';
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1280, height: 820 });
    await serveWindowsProjects(page, mode === 'local');
    if (mode === 'local' || mode === 'remote') await nativeShell(page);
    const capture = (state: string) => page.screenshot({ animations: 'disabled', caret: 'initial',
      path: resolve('../../.codex-tmp/windows-projects', mode + '-' + state + '.png') });
    await page.goto('/e2e/directory-sync-harness.html?projects&mode=' + (mobile ? 'web' : mode));
    if (mobile) await page.getByRole('button', { name: '打开聊天列表', exact: true }).click();
    const group = page.locator('section[aria-label="remoteai"]');
    const toggle = group.locator('button[aria-expanded]').first();
    await expect(page.locator('section[aria-label="docs"]')).toHaveCount(1, { timeout: 25_000 });
    await expect(group).toHaveCount(1);
    await expect(group.locator('[aria-label="已置顶"]')).toHaveCount(1);
    if (mode === 'local') {
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await capture('restored');
      await toggle.click();
    }
    for (const row of rows.slice(0, 3)) await expect(group.getByText(row.name, { exact: true })).toBeVisible();
    await capture('expanded');
    if (!mobile) await checkPinMenu(page, toggle);
    await toggle.click();
    await expect(group.getByText(rows[0].name)).toBeHidden();
    await capture('collapsed');
    await toggle.click();
    if (mode !== 'local') await page.evaluate(({ path, cwd }) => {
      const { directoryController } = window as unknown as { directoryController: ChatController };
      directoryController.guiTools.projects.list = async () =>
        [{ cwd, label: 'remoteai' }, { cwd: path, label: 'remoteai' }];
    }, { path: normal, cwd: extended });
    await group.getByRole('button', { name: '在 remoteai 中新建对话' }).click();
    if (mobile) {
      await page.getByRole('button', { name: '选择项目', exact: true }).click();
      await expect(page.getByText(normal, { exact: true })).toBeVisible();
      await expect(page.getByText(extended, { exact: true })).toHaveCount(0);
    } else {
      const trigger = page.locator('button[aria-haspopup="menu"]').filter({ hasText: 'remoteai' });
      await expect(trigger).toHaveAttribute('title', normal);
      await trigger.click();
      const option = page.getByRole('menuitemradio', { name: 'remoteai', exact: true });
      await expect(option).toHaveCount(1);
      await expect(option).toHaveAttribute('aria-checked', 'true');
      await expect(option).toHaveAttribute('title', normal);
      const search = page.getByRole('textbox', { name: '搜索项目', exact: true });
      await expect(search).toBeFocused();
      await search.fill(normal);
      await expect(option).toBeVisible();
    }
    await capture('picker');
    expect(errors).toEqual([]);
  });
}
