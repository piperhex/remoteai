import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localBackend, nativeShell } from './cli-gui-support';
import type { GuiEvent } from '../../../shared/conversation/types';
import { createRequire } from 'node:module';
const { projectFixtureThreads: rows }: typeof import('../../../shared/testing/projectRows')
  = createRequire(import.meta.url)('../../../shared/testing/projectRows.ts');

const output = resolve('../../.codex-tmp/hub/screenshots');
async function serveIndex(page: Page) {
  const calls: string[][] = [];
  await localBackend(page, false, { codexReady: true });
  await page.route('**/__codex_switch__/api/invoke', async (route, request) => {
    const { command, args = {} } = request.postDataJSON();
    if (command !== 'codex_gui_request') { await route.fallback(); return; }
    const body = args.request;
    let data: unknown;
    if (body.operation === 'list') {
      const start = Number(body.cursor ?? 0);
      data = { data: rows.slice(start, start + 50), nextCursor: String(start + 50) };
    } else if (body.operation === 'projectThreadIndex') {
      data = rows.map(({ id, cwd, updatedAt }) => ({ id, cwd, updatedAt }));
    } else if (body.operation === 'groupThreadSummaries') {
      calls.push(body.threadIds);
      data = rows.filter(thread => body.threadIds.includes(thread.id));
    } else { await route.fallback(); return; }
    await route.fulfill({ json: { ok: true, result: { data } } });
  });
  return calls;
}

async function notifyThread(page: Page, local: boolean, event: GuiEvent) {
  await page.evaluate(({ local, event }) => {
    const fixture = window as Window & {
      emitNativeTestEvent: (name: string, event: GuiEvent) => void;
      emitSidebarEvent: (event: GuiEvent) => void;
    };
    if (local) fixture.emitNativeTestEvent('codex-gui-event', event);
    else fixture.emitSidebarEvent(event);
  }, { local, event });
}

async function updateRecentThread(page: Page, mode: string) {
  const local = mode === 'local';
  const threadId = rows[0].id;
  const project = page.getByRole('region', { name: '界面设计', exact: true });
  const spinner = project.getByLabel('正在回复', { exact: true });
  await notifyThread(page, local, { method: 'turn/started', params: { threadId,
    turn: { id: 'turn', status: 'inProgress', items: [] } } });
  await expect(spinner).toBeVisible();
  const threadName = '更新项目进度';
  await notifyThread(page, local, { method: 'thread/name/updated', params: { threadId, threadName } });
  await expect(project.getByText(threadName, { exact: true })).toBeVisible();
  await page.screenshot({ path: resolve(output, `${mode}-group-active.png`), animations: 'disabled' });
  await notifyThread(page, local, { method: 'turn/completed', params: { threadId,
    turn: { id: 'turn', status: 'completed', items: [] } } });
  await expect(spinner).toHaveCount(0);
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode} keeps an expanded group visible during unrelated updates`, async ({ page }) => {
    const local = mode === 'local';
    // These rows are missing from the refreshed first page, but their summaries are already known.
    const members = rows.slice(90, 93);
    await page.setViewportSize({ width: 1280, height: 900 });
    if (local) await nativeShell(page);
    const calls = await serveIndex(page);
    await page.addInitScript(ids => {
      localStorage.setItem('codex-switch:gui-custom-groups', JSON.stringify({
        groups: [{ id: 'history', name: '历史分组', parentId: null }], projects: {},
        threads: Object.fromEntries(ids.map(id => [id, 'history'])),
      }));
    }, members.map(row => row.id));
    await page.goto(`/e2e/directory-sync-harness.html?projects&mode=${mode}${local ? '&native' : ''}`);
    const group = page.locator('[data-chat-drop-id="history"] button[aria-expanded]');
    const section = page.getByRole('region', { name: '历史分组', exact: true });
    const titles = members.map(row => section.getByText(row.name!, { exact: true }));
    await expect(titles[0]).toBeVisible({ timeout: 25_000 });
    await group.click();
    await expect(titles[0]).toBeHidden();
    await page.screenshot({ path: resolve(output, `${mode}-group-collapsed.png`), animations: 'disabled' });
    const refreshed = page.waitForResponse(response =>
      response.request().postData()?.includes('projectThreadIndex') === true);
    await page.getByRole('button', { name: mode === 'web' ? '刷新聊天' : '刷新对话', exact: true }).click();
    await refreshed;
    await group.click();
    for (const title of titles) await expect(title).toBeVisible();
    const memberLoads = () => calls.flat().filter(id => members.some(row => row.id === id));
    const before = memberLoads();
    // Waiting for visible titles alone would miss a frame of placeholders followed by the same titles.
    const nodes = await Promise.all(titles.map(title => title.elementHandle()));
    await updateRecentThread(page, mode);
    for (const node of nodes) expect(await node.evaluate(el => el.isConnected)).toBe(true);
    expect(memberLoads()).toEqual(before);
  });
}

for (const mode of ['local', 'remote', 'web', 'web-mobile']) {
  for (const large of [false, true]) {
    test(`${mode} project previews ${large ? 'enlarged dark' : 'default light'}`, async ({ page }) => {
      const mobile = mode === 'web-mobile';
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setViewportSize(mobile ? { width: 390, height: 844 }
        : large ? { width: 960, height: 900 } : { width: 1440, height: 980 });
      const calls = await serveIndex(page);
      const label = `${mode}-${large ? '20px-dark-narrow' : '14px-light'}`;
      const capture = (state: string) => page.screenshot({ path: resolve(output, `${label}-${state}.png`),
        animations: 'disabled' });
      await mkdir(output, { recursive: true });
      const params = `mode=${mobile ? 'web' : mode}${large ? '&large&dark' : ''}`;
      await page.goto(`/e2e/directory-sync-harness.html?projects&${params}`);
      if (mobile) await page.getByRole('button', { name: '打开聊天列表', exact: true }).click();
      const section = (name: string) => page.locator('section[aria-label="' + name + '"]');
      const first = section('界面设计');
      const oldest = section('项目 100');
      const row = (index: number) => page.getByRole('button', { name: rows[index].name!, exact: true });
      await expect(row(0)).toBeVisible({ timeout: 25_000 });
      await expect(oldest).toHaveCount(1);
      await expect(row(1000)).toBeVisible();
      await expect(row(5)).toHaveCount(0);
      await expect(row(1499)).toHaveCount(0);
      expect(calls.flat().length).toBeLessThanOrEqual(35);
      await capture('initial');
      await first.getByRole('button', { name: /^展开显示/ }).click();
      await expect(row(5)).toBeVisible();
      const more = first.getByRole('button', { name: '加载更多', exact: true });
      await expect(more).toHaveCount(1);
      const next = mode === 'local' ? 50 : mobile ? 25 : 35;
      await expect(row(next - 1)).toBeVisible();
      await expect(row(next)).toHaveCount(0);
      await more.scrollIntoViewIfNeeded();
      await capture('project-page');
      await more.click();
      await expect(row(next)).toBeVisible();
      expect(calls.at(-1)?.every(id => Number(id.slice('project-'.length)) < 1000)).toBeTruthy();
      await first.getByRole('button', { name: /^收起/ }).click();
      await expect(row(5)).toHaveCount(0);
      await expect(row(0)).toBeInViewport();
      await oldest.scrollIntoViewIfNeeded();
      await expect(row(1499)).toBeVisible();
      await row(1499).scrollIntoViewIfNeeded();
      await capture('oldest-project');
      expect(calls.flat().length).toBeLessThan(160);
      expect(errors).toEqual([]);
    });
  }
}
