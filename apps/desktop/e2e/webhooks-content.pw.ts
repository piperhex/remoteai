import { expect, test, type Page } from '@playwright/test';
import { desktopVisits } from './browser-visits';
import { assertSurfaceReadable } from './chat-surface-theme-checks';
import { HookFixture, local, remote, type Mode } from './webhooks-fixture';
import { button, dialog, open, panel, shot } from './webhooks-ui';

const modes: Mode[] = ['local', 'remote', 'web'];
const origin = 'https://review.example.test';
const commit = origin + '/project/commit/99a5b9478617508f0a370c6f433a0b44ee63a606';
const source = origin + '/project/blob/main/src/git/file_actions.rs#L254-L274';
const review = [
  '本次评审覆盖暂存区和工作区的文件删除逻辑。提交 [99a5b94](' + commit + ')。',
  '',
  '### 删除前的检查',
  '',
  '**请优先确认** [file_actions.rs:254–274](' + source + ') 中的 `remove_file` 调用。',
  '如果文件在确认后被修改，应保留最新内容。',
  '',
  '1. 在临时目录中准备一个已暂存的文件。',
  '2. 修改文件后再确认删除，核对工作区和暂存区。',
  '',
  '> 建议先运行针对性测试，再检查完整的构建结果。',
  '',
  '```sh',
  'cargo test file_actions',
  '```',
  '',
  '| 检查项 | 结果 |',
  '| --- | --- |',
  '| 暂存区保护 | 已通过 |',
  '| 并发修改 | 待复核 |',
  '',
  '查看 [构建日志](' + origin + '/actions/42) 或 [完整报告](' + origin + '/reports/42)。',
].join('\n');

function delivery(mode: Mode) {
  const fixture = new HookFixture();
  fixture.create(mode === 'local' ? local : remote, 'Dot 代码评审');
  fixture.receive(3);
  fixture.messages[0].title = '代码评审 · 99a5b94 确认删除与取消暂存';
  fixture.messages[0].message = review;
  return fixture;
}

async function checkLink(page: Page, mode: Mode, fixture: HookFixture) {
  const link = panel(page).getByRole('link', { name: 'file_actions.rs:254–274' });
  await expect(link).toHaveAttribute('href', source);
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  const visits = mode === 'web' ? undefined : await desktopVisits(page);
  await link.press('Enter');
  const preview = page.getByRole('dialog', { name: '内置浏览器' });
  await expect(preview.getByLabel('页面地址', { exact: true })).toHaveValue(source);
  if (visits) await expect.poll(() => visits).toEqual([source]);
  else {
    const frame = preview.locator('iframe[data-browser-frame]');
    await expect(frame).toHaveAttribute('src', source);
    const body = frame.contentFrame().locator('body');
    await expect(body).toHaveText('Review');
    expect(await body.evaluate(() => [window.opener, document.referrer])).toEqual([null, '']);
  }
  expect(page.context().pages()).toHaveLength(1);
  expect(fixture.openedUrls).toEqual([]);
  await button(preview, '关闭').click();
  await expect(preview).toHaveCount(0);
  await expect(link).toBeFocused();
}

function wideReport() {
  const columns = Array.from({ length: 12 }, (_, index) => '检查 ' + (index + 1));
  return [
    '检查完成，详细结果见下表。',
    '构建日志：' + origin + '/' + 'builds/'.repeat(20) + '42。',
    '',
    '![构建截图](' + origin + '/screenshot.png) · [本地文件](file:///C:/temp/result.txt)',
    '',
    '```text',
    'output: ' + 'x'.repeat(160),
    '```',
    '',
    columns.join(' | '),
    columns.map(() => '---').join(' | '),
    columns.map(() => '通过').join(' | '),
  ].join('\n');
}

async function scrollToActions(page: Page) {
  const article = panel(page).getByRole('article');
  await article.hover();
  await page.mouse.wheel(0, 2000);
  await expect(button(article, '标记为已处理')).toBeInViewport({ ratio: .99 });
}

for (const mode of modes) {
  test(mode + ' renders a Markdown review, opens only the selected link and forwards the source', async ({ page }) => {
    const fixture = delivery(mode);
    const requests: string[] = [];
    await page.context().route(origin + '/**', route => {
      requests.push(route.request().url());
      return route.fulfill({ contentType: 'text/plain', body: 'Review' });
    });
    await open(page, mode, fixture);
    const root = panel(page);
    const article = root.getByRole('article');
    await expect(article.getByRole('link', { name: '99a5b94' })).toHaveAttribute('href', commit);
    await expect(article).not.toContainText(origin);
    await expect(article.getByRole('heading', { name: '删除前的检查' })).toBeVisible();
    await expect(article.locator('p strong')).toHaveText('请优先确认');
    await expect(article.locator('p br')).toHaveCount(1);
    await expect(article.locator('ol li')).toHaveCount(2);
    await expect(article.locator('blockquote')).toContainText('针对性测试');
    await expect(article.locator('pre code')).toHaveText('cargo test file_actions');
    await expect(article.getByRole('cell', { name: '待复核' })).toBeVisible();
    await expect(article.locator('p strong')).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await expect(article.locator('p strong')).toHaveCSS('font-size', mode === 'web' ? '14px' : '12px');
    expect(requests).toEqual([]);
    expect(fixture.openedUrls).toEqual([]);
    await shot(page, mode + '-rich-light-14');
    await checkLink(page, mode, fixture);
    const editor = dialog(page).getByRole('textbox', { name: '消息内容' });
    await button(root, '追加到对话').click();
    await expect(editor).toHaveValue(review);
    await dialog(page).getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(fixture.requests.some(request => request.action.startsWith('forward'))).toBe(false);
    await button(root, '新建对话').click();
    await expect(editor).toHaveValue(review);
    await editor.focus();
    await expect(editor).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await shot(page, mode + '-rich-forward');
    await button(dialog(page), '确认发送').click();
    await expect(article.getByText('已发送到对话')).toBeVisible();
    expect(fixture.requests.find(request => request.action === 'forwardTo')?.message).toBe(review);
  });
}

for (const mode of modes) for (const size of [14, 20]) for (const dark of [false, true]) {
  const variant = [mode, 'rich', dark ? 'dark' : 'light', size].join('-');
  test(variant + ' keeps long code and links inside a narrow reader and scrolls only wide tables', async ({ page }) => {
    const fixture = delivery(mode);
    fixture.messages[1].message = wideReport();
    const requests: string[] = [];
    await page.context().route(origin + '/**', route => {
      requests.push(route.request().url());
      return route.abort();
    });
    await open(page, mode, fixture, size, dark);
    const root = panel(page);
    const article = root.getByRole('article');
    const rows = root.locator('aside').getByRole('button');
    await rows.filter({ hasText: '99a5b94' }).click();
    await page.setViewportSize({ width: mode === 'web' ? 912 : 840, height: 750 });
    const table = article.getByRole('table');
    const contained = () => article.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    await expect(table).toBeVisible();
    const viewport = table.locator('..');
    const overflow = () => viewport.evaluate(el => el.scrollWidth > el.clientWidth + 1);
    expect(await overflow()).toBe(false);
    expect(await contained()).toBe(true);
    await assertSurfaceReadable(article.locator('a, code, th, blockquote'));
    await shot(page, variant + '-narrow');
    const link = article.getByRole('link', { name: '99a5b94' });
    await link.hover();
    await assertSurfaceReadable(link);
    await scrollToActions(page);
    if (!await rows.first().isVisible()) await button(root, '返回列表').click();
    await rows.filter({ hasText: 'PR #43' }).click();
    const last = article.getByRole('columnheader', { name: '检查 12' });
    await expect(last).toBeAttached();
    await expect(article.getByRole('link', { name: '构建截图' })).toBeVisible();
    await expect(article.getByRole('link', { name: '本地文件' })).toHaveCount(0);
    expect(await contained()).toBe(true);
    expect(await overflow()).toBe(true);
    await expect(viewport).toHaveCSS('scrollbar-color', 'auto');
    expect(await viewport.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').height)).toBe('8px');
    await scrollToActions(page);
    await expect(viewport).toBeInViewport({ ratio: .99 });
    await viewport.hover();
    await page.mouse.wheel(3000, 0);
    await expect(last).toBeInViewport({ ratio: .95 });
    await shot(page, variant + '-wide-table');
    expect(requests).toEqual([]);
    expect(fixture.openedUrls).toEqual([]);
  });
}
