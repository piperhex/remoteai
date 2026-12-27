import { expect, test, type Page, type TestInfo } from '@playwright/test';

const label = '侧边聊天';
const main = (page: Page) => page.getByLabel('主聊天草稿');
const workspace = (page: Page) => page.locator('aside[data-details-panel]');
const panel = (page: Page) => workspace(page).getByRole('region', { name: label });
const field = (page: Page) => panel(page).getByRole('textbox');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function start(page: Page, query: string) {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await page.goto('/e2e/workspace-drawer-harness.html?sideChat&' + query);
  await button(page, '侧栏内容').click();
  await expect(workspace(page).getByRole('navigation').getByRole('button'))
    .toHaveText(['浏览器', 'Git', '文件浏览', label]);
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
}

async function exercise(page: Page, info: TestInfo, prefix: string) {
  const shot = (state: string) => capture(page, info, prefix + '-' + state);
  await shot('start');
  await button(page, '＋ 新增').click();
  const addition = page.getByRole('menuitem', { name: label, exact: true });
  await expect(addition).toBeVisible();
  await expect(page.locator('.workspace-drawer-add-menu:visible')).toHaveCSS('opacity', '1');
  await shot('menu');
  await addition.click();
  await expect(field(page)).toBeFocused();
  await expect(panel(page).getByRole('status')).toHaveCount(0);
  await expect(panel(page)).toContainText('基于主聊天的上下文提问');
  await expect(page.locator('body')).not.toHaveAttribute('data-created');
  await shot('empty');
  await field(page).fill('上面提到的工作树是什么？');
  await button(page, '关闭侧边聊天').click();
  await button(page, '侧栏内容').click();
  await workspace(page).getByRole('navigation').getByRole('button', { name: label }).click();
  await expect(field(page)).toHaveValue('上面提到的工作树是什么？');
  await field(page).press('Enter');
  await expect(panel(page)).toContainText('另一份工作目录');
  await expect(page.locator('body')).toHaveAttribute('data-created', '1');
  await field(page).fill('能列出它们吗？');
  await button(page, '发送问题').click();
  await expect(panel(page).locator('code')).toHaveText('git worktree list');
  await expect(page.locator('body')).toHaveAttribute('data-created', '1');
  await expect(main(page)).toHaveValue('还没发送的主聊天内容');
  await expect(panel(page).getByRole('article')).toHaveCount(2);
  expect(await panel(page).getByRole('log').evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await shot('answers');
  await field(page).fill('先停一下');
  await field(page).press('Enter');
  await expect(panel(page)).toContainText('正在查看上下文');
  await shot('stream');
  await button(page, '停止回答').click();
  await expect(panel(page)).toContainText('已停止');
  await expect(page.locator('body')).toHaveAttribute('data-interrupted', 'side-1');
  await button(page, '新建侧边聊天').click();
  await expect(panel(page)).not.toContainText('另一份工作目录');
  await field(page).fill('还没发出的另一个问题');
  await button(page, '侧边聊天记录').click();
  const previous = panel(page).getByRole('button', { name: /上面提到的工作树/ });
  await expect(previous).toBeVisible();
  const history = panel(page).getByRole('navigation');
  expect(await history.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await shot('history');
  await previous.click();
  await expect(panel(page)).toContainText('git worktree list');
  await expect(field(page)).toHaveValue('');
  await button(page, '新建侧边聊天').click();
  await expect(field(page)).toHaveValue('还没发出的另一个问题');
  await field(page).press('Shift+Enter');
  await expect(field(page)).toHaveValue('还没发出的另一个问题\n');
  await field(page).press('Escape');
  await expect(workspace(page)).toBeHidden();
  await page.keyboard.press('Control+Alt+s');
  await expect(field(page)).toBeFocused();
  await expect(page.locator('body')).toHaveAttribute('data-created', '1');
  await button(page, '最小化详情抽屉').click();
  await page.getByLabel('Project').selectOption({ label: 'Project B' });
  await page.keyboard.press('Control+Alt+s');
  await expect(field(page)).toHaveValue('');
  await button(page, '侧边聊天记录').click();
  await expect(panel(page)).toContainText('暂无侧边聊天记录');
  await expect(main(page)).toHaveValue('还没发送的主聊天内容');
}

async function scrollHistory(page: Page, info: TestInfo, prefix: string) {
  await button(page, label).click();
  await button(page, '侧边聊天记录').click();
  const list = panel(page).getByRole('navigation');
  await expect(list.getByRole('button')).toHaveCount(31);
  const log = panel(page).getByRole('log');
  const checkScroll = async (locator: typeof list) => {
    const metrics = await locator.evaluate(node => ({
      overflow: node.scrollHeight > node.clientHeight,
      gap: node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right,
      width: getComputedStyle(node, '::-webkit-scrollbar').width,
      minimum: getComputedStyle(node, '::-webkit-scrollbar-thumb').minHeight,
    }));
    expect(metrics).toEqual({ overflow: true, gap: 0, width: '8px', minimum: '36px' });
    await locator.hover();
  };
  await checkScroll(list);
  await page.mouse.wheel(0, 5000);
  await expect(button(page, '加载更多')).toBeInViewport();
  await button(page, '加载更多').click();
  await page.mouse.wheel(0, 5000);
  const last = list.getByRole('button', { name: /工作树使用问题 32/ });
  await expect(last).toBeInViewport();
  await capture(page, info, prefix + '-long-list');
  await last.click();
  await expect(log.getByRole('article')).toHaveCount(12);
  await checkScroll(log);
  await page.mouse.wheel(0, -5000);
  await expect(button(page, '加载更早的消息')).toBeInViewport();
  const first = log.getByText('第 13 个问题', { exact: true });
  await button(page, '加载更早的消息').click();
  await expect(log.getByRole('article')).toHaveCount(24);
  await expect(first).toBeInViewport();
  await log.hover();
  await page.mouse.wheel(0, 9000);
  await expect(log.getByText('第 24 个问题', { exact: true })).toBeInViewport();
  await capture(page, info, prefix + '-long-chat');
}

for (const mode of ['local', 'remote', 'web']) {
  for (const enlarged of [false, true]) {
    const prefix = mode + (enlarged ? '-dark-font20' : '-light-font14');
    test(prefix + ' opens side chat from the list and plus, streams, stops and restores it', async ({ page }, info) => {
      await page.setViewportSize({ width: enlarged ? 1024 : 1440, height: 900 });
      await start(page, 'mode=' + mode + (enlarged ? '&font=20&dark' : '&font=14'));
      await exercise(page, info, prefix);
    });
    test(prefix + ' scrolls through paginated history and messages', async ({ page }, info) => {
      await page.setViewportSize({ width: enlarged ? 1024 : 1440, height: 900 });
      await start(page, 'many&mode=' + mode + (enlarged ? '&font=20&dark' : '&font=14'));
      await scrollHistory(page, info, prefix);
    });
  }
}

test('does not send to the main conversation if it is new or lacks attachment support', async ({ page }) => {
  for (const [query, message] of [['draft', '请先在主聊天中发送'], ['unsupported', '当前对话不支持']]) {
    await start(page, query);
    await button(page, label).click();
    await expect(panel(page)).toContainText(message);
    await expect(field(page)).toBeDisabled();
    await expect(page.locator('body')).not.toHaveAttribute('data-created');
  }
});

test('keeps a failed question available without submitting twice', async ({ page }) => {
  await start(page, 'mode=local');
  await button(page, label).click();
  await field(page).fill('发送失败');
  await field(page).press('Enter');
  await expect(panel(page).getByRole('alert')).toContainText('发送失败');
  await expect(field(page)).toHaveValue('发送失败');
  await field(page).fill('修改后提交');
  await button(page, '发送问题').click();
  await expect(panel(page)).toContainText('另一份工作目录');
  await expect(page.locator('body')).toHaveAttribute('data-created', '1');
});
