import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { localBackend } from './cli-gui-support';
import { sidebarCodexThread, type createCliGuiFixture } from './cli-gui-fixture';

const evidence = resolve('../../.codex-tmp/chat-notice');
const reason = testText('client.errorsCodexGui.tooManyQueuedMessagesOrInvalidContentRemoveSomeAttachments');
const fallbackKey = 'client.desktopGuiErrors.couldNotConfirmWhetherTheLastMessageWasSentCheck';
const reply = '已读取项目说明，接下来会检查共享组件和现有测试，确认不同窗口下的显示是否一致。';
const turns = [{ id: 'turn', status: 'completed', items: [
  { id: 'command', type: 'commandExecution', command: 'git status', status: 'completed', exitCode: 0 },
  { id: 'answer', type: 'agentMessage', text: reply },
] }];
const history = Array.from({ length: 16 }, (_, index) => ({
  id: `turn-${index}`, status: 'completed',
  items: [{ id: `answer-${index}`, type: 'agentMessage', text: `历史消息 ${index + 1}` }],
}));
type NoticeWindow = Window & {
  cliFixture: ReturnType<typeof createCliGuiFixture>;
  reportDeliveryIssue: (error: string) => void;
  setCliLanguage: (language: string) => void;
};

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function showIssue(page: Page, error: string) {
  await page.evaluate(value => (window as NoticeWindow).reportDeliveryIssue(value), error);
  const notice = page.getByRole('alert');
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveText(error || testText(fallbackKey));
  await expect(page.getByText('发送结果待核实')).toHaveCount(0);
  await expect(page.getByText(/电脑尚未确认这条消息/)).toHaveCount(0);
  return notice;
}

async function checkLayout(page: Page, error: string) {
  const notice = await showIssue(page, error);
  const message = await page.getByText(reply, { exact: true }).boundingBox();
  const layout = await notice.evaluate(node => {
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    const text = node.querySelector('.ant-alert-message') ?? node;
    const range = document.createRange();
    range.selectNodeContents(text);
    return { left: box.left + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight),
      color: getComputedStyle(text).color, lines: range.getClientRects().length,
      overflow: node.scrollWidth - node.clientWidth, caret: style.caretColor };
  });
  expect(message).not.toBeNull();
  expect(layout.left).toBeCloseTo(message!.x, 0);
  expect(layout.right).toBeCloseTo(message!.x + message!.width, 0);
  expect(layout.overflow).toBeLessThanOrEqual(1);
  const [red, green, blue] = layout.color.match(/\d+/g)!.map(Number);
  expect(red).toBeGreaterThan(Math.max(green, blue));
  expect(layout.caret).toBe('rgba(0, 0, 0, 0)');
  return layout.lines;
}

async function checkComposer(page: Page) {
  const editor = page.getByRole('textbox', { name: /^(聊天)?消息$/ });
  await editor.fill('请检查附件');
  await expect(editor).toBeFocused();
  await expect(editor).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
}

async function openConversation(page: Page, mode: string, large: boolean, overflow = false) {
  const phone = mode === 'mobile';
  const viewport = phone ? { width: 393, height: 873 } : { width: large ? 940 : 1440, height: 900 };
  await page.setViewportSize(viewport);
  const fixture = await localBackend(page);
  const thread = fixture.codexThreads[0];
  thread.turns = overflow ? [...history, ...turns] : turns;
  const query = `mode=${phone ? 'web' : mode}&deliveryNotice${large ? '&dark&large' : ''}`;
  await page.goto('/e2e/cli-gui-harness.html?' + query);
  await page.waitForFunction(() => 'reportDeliveryIssue' in window);
  await page.evaluate(items => { (window as NoticeWindow).cliFixture.codexThreads[0].turns = items; }, thread.turns);
  if (phone) await page.getByRole('button', { name: '打开聊天列表', exact: true }).click();
  await page.getByRole('button', { name: sidebarCodexThread.name!, exact: true }).click();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
  await checkComposer(page);
}

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  for (const large of [false, true]) {
    const label = mode + (large ? '-dark-20' : '-light-14');
    test(`one wrapping delivery notice aligned with the conversation in ${label}`, async ({ page }) => {
      await openConversation(page, mode, large);
      const lines = await checkLayout(page, reason);
      if (mode === 'mobile' && large) expect(lines).toBeGreaterThan(1);
      else expect(lines).toBe(1);
      const capture = async (state: string) => page.screenshot({
        path: resolve(evidence, `${label}-${state}.png`), animations: 'disabled', caret: 'initial',
      });
      await capture('error');
      if (mode !== 'local') {
        await checkLayout(page, '');
        await capture('unknown');
        for (const language of ['en', 'ja', 'ru', 'zh']) {
          await page.evaluate(locale => (window as NoticeWindow).setCliLanguage(locale), language);
          await expect(page.getByRole('alert')).toHaveText(testText(fallbackKey, {}, language));
        }
      }
      expect(await checkLayout(page, 'A'.repeat(180))).toBeGreaterThan(1);
      if (mode === 'local') {
        await page.locator('.ant-alert-close-icon').click();
        await expect(page.getByRole('alert')).toHaveCount(0);
      }
    });
    if (mode === 'web') test(`notice stays aligned when chat history scrolls in ${label}`, async ({ page }) => {
      await openConversation(page, mode, large, true);
      await checkLayout(page, reason);
      const history = page.locator('.chat-messages');
      await history.hover();
      await page.mouse.wheel(0, -500);
      const remaining = () => history.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
      await expect.poll(remaining).toBeGreaterThan(100);
      await page.mouse.wheel(0, 10000);
      await expect.poll(remaining).toBeLessThan(2);
      await expect(page.getByText(reply, { exact: true })).toBeInViewport();
      await checkLayout(page, reason);
      await page.screenshot({
        path: resolve(evidence, `${label}-scroll.png`), animations: 'disabled', caret: 'initial',
      });
    });
  }
}
