import { expect, test, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { localBackend } from './cli-gui-support';
import { diagnosticsUpdates } from './diagnostics-updates';

test.use({
  launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }),
  deviceScaleFactor: 1.5,
});

const transparent = 'rgba(0, 0, 0, 0)';
const response = JSON.stringify({ status: 'completed', output: [{ type: 'message', text: 'Hello' }] });

for (const mode of ['local', 'remote']) {
  test(`${mode} desktop keeps the composer caret visible after clicking a button`, async ({ page }, info) => {
    await localBackend(page);
    await page.goto(`/e2e/agent-drafts-harness.html?mode=${mode}`, { waitUntil: 'domcontentloaded' });
    const project = page.getByRole('button', { name: 'project-a', exact: true });
    await project.click();
    await expect(project).toHaveCSS('caret-color', transparent);
    const input = page.getByRole('textbox', { name: mode === 'local' ? '消息' : '聊天消息', exact: true });
    await expect(input).toBeEditable();
    await input.fill('检查光标');
    await input.press('ArrowLeft');
    await expect(input).toBeFocused();
    expect(await input.evaluate(field => field instanceof HTMLTextAreaElement
      ? field.selectionStart : window.getSelection()?.focusOffset)).toBe(3);
    await expect(input).not.toHaveCSS('caret-color', transparent);
    await page.screenshot({ path: info.outputPath('draft.png'), animations: 'disabled', caret: 'initial',
      style: 'textarea, [contenteditable] { caret-animation: manual; }' });
  });
}

test('the file editor retains selections but hides its own cursor when read-only', async ({ page }, info) => {
  await page.goto('/e2e/project-browser-harness.html?mode=local');
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await page.getByRole('treeitem', { name: 'notes.txt', exact: true }).click();
  const editor = page.getByRole('textbox', { name: '文件内容', exact: true });
  const cursor = page.locator('.cm-cursor-primary');
  await editor.press('Control+Home');
  await expect(cursor).toBeVisible();
  await page.getByRole('button', { name: '切换连接' }).click();
  await expect(editor).toHaveAttribute('aria-readonly', 'true');
  await editor.press('Control+Home');
  await expect(editor).toBeFocused();
  await expect(cursor).toBeHidden();
  await editor.press('Shift+End');
  await expect(page.locator('.cm-selectionBackground').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('read-only.png'), animations: 'disabled', caret: 'initial' });
  await page.getByRole('button', { name: '切换连接' }).click();
  await editor.press('Control+End');
  await expect(cursor).toBeVisible();
});

async function openRequest(page: Page) {
  const session = {
    id: 'demo', title: '检查请求结果', client: 'codex_switch_gui', connectedAt: 1, lastSeenAt: 2,
    activeRequests: 1, requestCount: 2, totalTokens: 20, inputTokens: 8, outputTokens: 12,
    reasoningTokens: 0, cachedTokens: 0,
  };
  const requests = [{ id: 2, startedAt: 2 }, { id: 1, startedAt: 1, statusCode: 200, responseTimeMs: 450 }];
  let summaryReads = 0;
  const feed = await diagnosticsUpdates(page, {
    snapshot: input => {
      if (input.operation === 'proxySessions') return [session];
      if (input.operation === 'proxyRequests' && input.sessionId === session.id) return requests;
      return { entries: [], total: 0, page: 1, hasMore: false, snapshotId: null };
    },
    invoke(command, args) {
      if (command !== 'list_proxy_session_requests') return [];
      if (args.view === 'summary') { summaryReads++; return []; }
      return [{ ...requests[1], response }];
    },
  });
  await page.goto('/e2e/error-diagnostics-harness.html?logs');
  await page.getByText('代理日志', { exact: true }).click();
  await page.getByRole('button', { name: '查看详情' }).click();
  await page.getByRole('button', { name: '#1', exact: true }).click();
  return async () => {
    expect(feed.count('proxyRequests')).toBe(1);
    await feed.push('proxySessions', [{ ...session, requestCount: 3, lastSeenAt: 3 }]);
    await feed.push('proxyRequests', [{ id: 3, startedAt: 3 }, ...requests]);
    await expect(page.getByRole('button', { name: '#3', exact: true })).toBeVisible();
    await expect(page.getByRole('complementary', { name: /请求详情/ })).toContainText('3 次请求');
    expect(summaryReads).toBe(0);
  };
}

test('request tabs and read-only text hide browsing carets while search stays editable', async ({ page }, info) => {
  const pushRequest = await openRequest(page);
  const panel = page.getByRole('complementary', { name: /请求详情/ });
  const tab = panel.getByRole('tab', { name: '响应', exact: true });
  await tab.click();
  const json = panel.locator('.cm-content');
  await expect(json).toContainText('completed');
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await panel.screenshot({ path: info.outputPath('response.png'), animations: 'disabled', caret: 'initial' });
  for (const item of [tab, page.getByText('代理日志', { exact: true }), panel.locator('header strong'),
    panel.getByRole('row', { name: '#1' }), panel.getByRole('button', { name: '#1', exact: true }), json]) {
    await expect(item).toHaveCSS('caret-color', transparent);
  }

  await panel.getByText('纯文本', { exact: true }).click();
  const text = panel.locator('pre');
  await expect(text).toHaveCSS('caret-color', transparent);
  // A transparent caret must still move when browsing is explicitly enabled.
  await text.click();
  await text.evaluate(node => window.getSelection()?.collapse(node.firstChild, 1));
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => window.getSelection()?.focusOffset)).toBe(2);
  await text.selectText();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(response);
  await page.keyboard.press('Control+f');
  const search = panel.getByRole('textbox', { name: '搜索内容' });
  await expect(search).toBeFocused();
  await expect(search).not.toHaveCSS('caret-color', transparent);
  await search.pressSequentially('stats');
  await search.press('ArrowLeft');
  await search.press('u');
  await expect(search).toHaveValue('status');
  await expect(panel.locator('mark[aria-current]')).toHaveText('status');
  await pushRequest();
  await expect(search).toBeFocused();
  await panel.screenshot({ path: info.outputPath('search.png'), animations: 'disabled', caret: 'initial',
    style: 'input { caret-animation: manual; }' });
});
