import { expect, test } from '@playwright/test';
import type {} from './download-manager-harness';

interface FileRequest { action: string; id?: string; name?: string; size?: number; reveal?: boolean;
  request?: FileRequest; operation?: { action: string; id?: string; active?: string[] };
  task?: import('../../../shared/downloads/types').DownloadTask; offset?: number; data?: string }
declare global { interface Window { downloadRevealFixture: { requests: FileRequest[]; fail: boolean } } }

test.beforeEach(async ({ page }) => {
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.addInitScript(() => {
    const fixture = { requests: [] as FileRequest[], fail: false };
    window.downloadRevealFixture = fixture;
    const tasks = new Map<string, import('../../../shared/downloads/types').DownloadTask>();
    Object.defineProperty(window, 'indexedDB', { value: {
      databases: async () => [], open: () => { throw new Error('Desktop must not open IndexedDB'); },
    } });
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      transformCallback: () => 1, unregisterCallback: () => {},
      invoke: async (command: string, args: { request?: FileRequest } | ArrayBuffer,
        options?: { headers: Record<string, string> }) => {
        if (command === 'browser_downloads') return [];
        if (command === 'download_file_write' && args instanceof ArrayBuffer) {
          fixture.requests.push({ action: 'write', id: options?.headers['x-download-id'], size: args.byteLength });
          return null;
        }
        if (args instanceof ArrayBuffer) throw new Error('Unexpected binary request');
        if (command !== 'download_file_action' || !args.request) throw new Error('Unused fixture command');
        if (args.request.action === 'session') {
          const operation = args.request.operation!;
          if (operation.action === 'snapshot') return { tasks: [...tasks.values()], activeIds: operation.active!, pauseIds: [] };
          return true;
        }
        if (args.request.action === 'owned') args.request = args.request.request!;
        fixture.requests.push(args.request);
        if (fixture.fail && (args.request.action === 'reveal' || args.request.reveal)) {
          throw new Error('Private system path');
        }
        const request = args.request;
        if (request.action === 'list') return [...tasks.values()];
        if (request.task) {
          const task = { ...request.task, ...(request.action === 'beginLegacy' ? { status: 'downloading' as const } : {}) };
          tasks.set(task.id, task); return task;
        }
        if (request.action === 'legacy') {
          const task = { ...tasks.get(request.id!)!, received: request.offset! + atob(request.data!).length };
          tasks.set(task.id, task); return task;
        }
        return null;
      },
    } });
  });
});

for (const mode of ['local', 'remote'] as const) {
  test(`${mode} the external opener is called only after picking it from the menu`, async ({ page }) => {
    await page.goto('/e2e/download-manager-harness.html?collapsed');
    await page.evaluate(async selected => {
      window.desktopDownloads.delay = 0;
      if (selected === 'local') await window.desktopDownloads.addLocal('offline.html');
      else await window.desktopDownloads.addRemote('report.PDF');
    }, mode);
    await page.getByRole('navigation').getByRole('button', { name: '下载管理', exact: true }).click();
    const button = page.locator('.dw-ready-row').getByRole('button',
      { name: mode === 'local' ? '打开' : '打开方式', exact: true });
    await expect(button).toBeEnabled();
    await page.getByRole('button', { name: '断开办公电脑' }).click();
    await button.click();
    const opens = () => page.evaluate(() => window.downloadRevealFixture.requests.filter(r => r.action === 'open'));
    await expect(page.getByRole('menuitem', { name: '在内置浏览器中打开' })).toBeVisible();
    expect(await opens()).toHaveLength(0);
    await page.getByRole('menuitem', { name: '用外部应用打开' }).click();
    await expect.poll(opens).toEqual([{ action: 'open', id: expect.any(String) }]);
    expect(page.context().pages()).toHaveLength(1);
  });
}

for (const mode of ['local', 'remote'] as const) for (const narrow of [false, true]) {
  test(`${mode} downloads reveal verified local content${narrow ? ' in a narrow dark window' : ''}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: narrow ? 1000 : 1674, height: 900 });
    await page.goto(`/e2e/download-manager-harness.html?collapsed${narrow ? '&dark' : ''}`);
    await page.evaluate(async selectedMode => {
      window.desktopDownloads.delay = 0;
      if (selectedMode === 'local') await window.desktopDownloads.addLocal('本地报告.md');
      else await window.desktopDownloads.addRemote('远程安装包.apk');
    }, mode);
    await page.getByRole('navigation').getByRole('button', { name: '下载管理', exact: true }).click();
    const row = page.locator('.dw-ready-row');
    const reveal = row.getByRole('button', { name: '在资源管理器中打开', exact: true });
    await expect(reveal).toBeEnabled();
    await page.getByRole('button', { name: '断开办公电脑', exact: true }).click();
    const before = await page.evaluate(() => window.downloadRevealFixture.requests.length);
    await reveal.click();
    await expect(reveal).toBeEnabled();
    const requests = await page.evaluate(() => window.downloadRevealFixture.requests);
    expect(requests.length).toBe(before + 1);
    expect(requests.filter(request => request.action === 'legacy')).toHaveLength(32);
    expect(requests.filter(request => request.action === 'write')).toHaveLength(0);
    const id = requests.at(-1)!.id;
    expect(requests.at(-1)).toEqual({ action: 'reveal', id });
    expect(requests.some(request => request.action === 'open')).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `../../.codex-tmp/download-reveal-${mode}${narrow ? '-narrow-dark' : ''}.png`,
      fullPage: true });
    await row.getByRole('button', { name: '打开', exact: true }).click();
    await expect(reveal).toBeEnabled();
    expect(await page.evaluate(() => window.downloadRevealFixture.requests.at(-1)))
      .toEqual({ action: 'open', id });
    await page.evaluate(() => { window.downloadRevealFixture.fail = true; });
    await reveal.click();
    await expect(page.getByRole('alert')).toHaveText('打开未完成，请重试或保存到设备后打开。');
    await expect(reveal).toBeEnabled();
    await expect(row).toContainText('文件已就绪');
    expect(await page.evaluate(() => window.downloadRevealFixture.requests.at(-1)?.action)).toBe('reveal');
    await page.screenshot({ path: `../../.codex-tmp/download-reveal-${mode}${narrow ? '-narrow-dark' : ''}-error.png`,
      fullPage: true });
  });
}
