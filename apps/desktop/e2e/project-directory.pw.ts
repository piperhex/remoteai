import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localBackend } from './cli-gui-support';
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
