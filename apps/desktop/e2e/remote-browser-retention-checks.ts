import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import './chat-harness-types';
import type {} from './remote-gui-native-fixture';

interface Options {
  context: BrowserContext; page: Page; info: TestInfo; endpoint: string;
  mode: 'light' | 'dark'; blocked: boolean;
}

async function openHost({ context, endpoint, blocked }: Options) {
  const host = await context.newPage();
  await host.goto('/e2e/chat-harness.html?role=desktop&demo&device=computer-one&title=浏览器切换检查'
    + `&blocked=${blocked}&socket=${encodeURIComponent(endpoint)}`);
  await expect(host.locator('#status')).toHaveText('registered');
  await host.evaluate(() => {
    window.chatTest.demoState().threads[0].turns = [{ id: 'history', status: 'completed', items:
      Array.from({ length: 10 }, (_, index) => ({ id: `retained-${index}`, type: 'agentMessage', phase: 'final_answer',
        text: `阅读记录 ${index}\n\n` + '切换到内置浏览器查看资料后，聊天内容和阅读位置应当保留。\n\n'.repeat(4) })),
    }];
  });
  return host;
}

const historyReads = (host: Page) => host.evaluate(() => window.chatTest.demoState().operations
  .filter(operation => operation.operation === 'syncHistory').length);
const connections = (page: Page) => page.evaluate(() => window.remoteGuiFixture.commands
  .filter(command => command === 'gui_remote_open').length);

async function roundTrip({ page, info, mode, blocked }: Options, host: Page) {
  const items = page.locator('[data-message-id^="retained-"]');
  const viewport = page.getByLabel('聊天记录');
  await expect(items).toHaveCount(10);
  await expect(items.last()).toBeInViewport();
  const input = page.getByRole('textbox', { name: '聊天消息', exact: true });
  await input.fill('返回后继续编辑这条草稿');
  await viewport.evaluate(node => {
    node.scrollTop = node.scrollHeight - node.clientHeight * 2;
    node.dispatchEvent(new Event('scroll'));
  });
  await expect(page.getByRole('button', { name: '回到底部', exact: true })).toBeVisible();
  const top = await viewport.evaluate(node => node.scrollTop);
  const count = await connections(page);
  const label = `pc-remote-${mode}-${blocked ? 'relay' : 'direct'}`;
  await page.screenshot({ path: info.outputPath(`${label}-chat-before.png`) });
  await page.getByRole('navigation', { name: '页面切换' }).getByRole('button', { name: '浏览器' }).click();
  await expect(page.frameLocator('iframe[title="项目资料"]').getByRole('heading', { name: '项目资料' })).toBeVisible();
  await expect(items).toHaveCount(10);
  await page.screenshot({ path: info.outputPath(`${label}-browser.png`) });
  await host.evaluate(() => window.chatTest.setHistoryDelay(5000));
  const reads = await historyReads(host);
  await page.getByRole('navigation', { name: '页面切换' }).getByRole('button', { name: '聊天', exact: true }).click();
  await expect.poll(() => historyReads(host)).toBeGreaterThan(reads);
  await expect(page.getByText('正在加载聊天记录…', { exact: true })).toHaveCount(0);
  await expect(items).toHaveCount(10);
  expect(await viewport.evaluate(node => node.scrollTop)).toBeCloseTo(top, 0);
  await expect(input).toHaveValue('返回后继续编辑这条草稿');
  expect(await connections(page)).toBe(count);
  await page.screenshot({ path: info.outputPath(`${label}-chat-returned-during-refresh.png`) });
}

export async function checkRemoteBrowserRetention(options: Options) {
  const { page, mode, blocked, endpoint } = options;
  const host = await openHost(options);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/e2e/remote-gui-harness.html?retention'
    + `${mode === 'dark' ? '&dark' : ''}&socket=${encodeURIComponent(endpoint)}`);
  await page.bringToFront();
  await page.getByRole('button', { name: /^切换主机：/ }).click();
  await page.getByRole('menuitemradio', { name: /Office PC/ }).click();
  await expect(page.locator('.gui-remote-workspace:visible .chat-connection-status'))
    .toContainText(blocked ? 'Relay' : 'P2P', { timeout: 20_000 });
  await page.getByRole('button', { name: '浏览器切换检查', exact: true }).click();
  await roundTrip(options, host);
  expect(await host.evaluate(() => window.chatTest.demoState().streamErrors)).toEqual([]);
}
