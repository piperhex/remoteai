import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { operation } from './library-document-operations';
import { desktop, navigation, openDraft, withChat } from './library-reference-host';
import { openLoungeAction } from './lounge-mobile-actions';
import { pressAndHold } from './mind-map-support';
import type { Mode } from './replica-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const label = '引用到 Agent Hub';
const draft = '请看看大家提到的发布时间，再帮我回复。';
const messages = ['发布说明已经整理好了。', '周五下午三点发布，可以吗？', '那我先把测试安排好。'];
const agentText = '周五下午三点可以，谢谢！';
const peer = { id: 'fixture-bob', account: '小林' };
type Frame = { id: string; to?: string; text: string; reply?: { id: string } };
type Case = { mode: Mode; dark: boolean; direct: boolean; write: boolean; prefix: string };

function lounge(page: Page, scenario: Case) {
  const self = { id: desktop(scenario.mode) ? 'owner' : 'alice', account: '小周' };
  const sent: Frame[] = [];
  const beforeOpen = () => page.routeWebSocket('**/lounge/socket', route => {
    const push = (frame: object) => route.send(JSON.stringify(frame));
    let initialized = false;
    const ready = () => {
      push({ type: 'ready', user: self, direct: true, receipts: true, blocked: [] });
      if (initialized) return;
      initialized = true;
      const message = (text: string, index: number, direct: boolean) => ({
        type: 'message', text, id: 'message-' + index, sender: peer, images: [],
        ...(direct && { recipient: self, generation: 0, receipts: true }),
        sentAt: new Date(Date.now() - (10 - index) * 60_000).toISOString(),
      });
      messages.forEach((text, i) => push(message(text, i * 2, scenario.direct)));
      push(message('另一个会话的内容', 1, !scenario.direct));
    };
    route.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.type === 'authenticate') ready();
      if (frame.type === 'ping') push({ type: 'pong' });
      if (frame.type === 'receipt') push({ type: 'receipt-confirm', id: frame.id, from: frame.to,
        to: self.id, status: frame.status });
      if (frame.type !== 'message') return;
      sent.push(frame);
      push({ ...frame, sender: self, sentAt: new Date().toISOString(), ...(frame.to && { recipient: peer }) });
      if (frame.to) push({ type: 'receipt', id: frame.id, from: frame.to, to: self.id, status: 'delivered' });
    });
  });
  return { sent, beforeOpen };
}

async function capture(page: Page, name: string) {
  const output = process.env.LOUNGE_AGENT_SCREENSHOTS;
  if (output) await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled', caret: 'initial' });
}

async function enterChat(page: Page, { mode, direct }: Case) {
  if (mode === 'phone') {
    await navigation(page, mode, '发现').click();
    await page.locator('.discovery-lounge').click();
    await page.getByRole('button', { name: direct ? '与 小林 私聊' : '群聊', exact: true }).click();
  } else {
    await navigation(page, mode, '在线交流').click();
    if (direct) await page.getByRole('button', { name: '与 小林 私聊', exact: true }).first().click();
  }
}

async function openMessage(page: Page, scenario: Case) {
  const { direct } = scenario;
  await enterChat(page, scenario);
  await expect(page.locator('.lounge-bubble').filter({ hasText: messages[1] })).toBeVisible();
  if (direct) await openLoungeAction(page, '历史记录');
  const container = direct ? '.lounge-history-message' : '.lounge-message';
  const bubble = page.locator(container + ' .lounge-bubble').filter({ hasText: messages[1] });
  await expect(bubble).toBeVisible();
  await bubble.scrollIntoViewIfNeeded();
  return bubble;
}

async function menuReady(reference: Locator, page: Page, mode: Mode) {
  await reference.click({ trial: true });
  await expect(reference).toBeInViewport({ ratio: 1 });
  if (mode !== 'phone') {
    const menu = page.locator('.lounge-context-menu:visible');
    await expect(menu).not.toHaveClass(/slide-.*-(enter|appear)/);
    await expect(menu).toHaveCSS('opacity', '1');
  }
}

async function chooseReference(page: Page, bubble: Locator, { prefix, write, mode, direct }: Case) {
  const reference = page.getByRole('menuitem', { name: label, exact: true });
  const dialog = page.getByRole('dialog', { name: label });
  const allow = dialog.getByRole('checkbox');
  await bubble.click({ button: 'right' });
  await menuReady(reference, page, mode);
  await expect(reference).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const choices = await page.getByRole('menuitem').allTextContents();
  if (mode === 'phone' && direct) expect(choices).toEqual(['复制', '引用回复', label, '个人资料', '发起私聊']);
  await capture(page, prefix + '-mouse');
  await reference.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('opacity', '1');
  await expect(dialog).not.toHaveClass(/zoom-enter|zoom-appear/);
  await expect(allow).not.toBeChecked();
  await expect(dialog).toContainText(messages[1]);
  await expect(dialog).toContainText('前后各 10 条消息');
  await expect(dialog).toContainText('8 小时');
  await capture(page, prefix + '-read');
  await allow.check();
  await dialog.getByRole('button', { name: /取\s*消/ }).click();
  await expect(dialog).toBeHidden();
  await pressAndHold(page, bubble, reference);
  await menuReady(reference, page, mode);
  await expect(page.getByRole('menuitem')).toHaveText(choices);
  await capture(page, prefix + '-touch');
  await reference.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toHaveClass(/zoom-enter|zoom-appear/);
  await expect(allow).not.toBeChecked();
  if (write) {
    await allow.check();
    await expect(allow).toBeChecked();
    await capture(page, prefix + '-write');
  }
  const add = dialog.getByRole('button', { name: '添加引用' });
  await expect(add).toBeInViewport({ ratio: 1 });
  await add.click();
}

async function submit(page: Page, host: Page, scenario: Case) {
  const input = await openDraft(page, scenario.mode);
  await expect(input).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await input.fill(draft);
  await host.evaluate(() => { window.discoveryAgent = {}; });
  const bubble = await openMessage(page, scenario);
  await chooseReference(page, bubble, scenario);
  const chip = page.locator('button[aria-label^="移除"][aria-label*="[在线交流]"]:visible');
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveAccessibleName(scenario.write ? /允许发言/ : /只读/);
  await expect(input).toBeEditable();
  if (scenario.mode === 'local') await expect(input).toHaveText(draft);
  else await expect(input).toHaveValue(draft);
  await input.focus();
  await capture(page, scenario.prefix + '-draft');
  expect(await host.evaluate(() => window.discoveryAgent?.attachments)).toBeUndefined();
  await page.getByRole('button', { name: '发送消息', exact: true }).filter({ visible: true }).first().click();
  await host.waitForFunction(() => !!window.discoveryAgent?.attachments?.length, undefined, { timeout: 15_000 });
  const uploads = await host.evaluate(() => window.discoveryAgent!.attachments!);
  expect(uploads).toHaveLength(1);
  expect(uploads[0].discovery).toMatchObject({ module: 'lounge', allowSend: scenario.write });
  const data = JSON.parse(Buffer.from(uploads[0].data!, 'base64').toString());
  expect(data).toMatchObject({ chat: scenario.direct ? 'direct' : 'group', message: { text: messages[1] } });
  expect(JSON.stringify(data)).not.toContain(peer.id);
}

async function exerciseAgent(host: Page, { direct, write }: Case, sent: Frame[]) {
  const context = await operation(host, 'lounge', { action: 'read', before: 3, after: 3 });
  expect(context).toMatchObject({ status: 'context', message: { text: messages[1] },
    before: [{ text: messages[0] }], after: [{ text: messages[2] }] });
  const response = await operation(host, 'lounge', { action: 'send', text: agentText, replyToReference: direct });
  if (!write) {
    expect(response.status).toBe('readOnly');
    expect(sent).toEqual([]);
    return;
  }
  expect(response.status).toBe(direct ? 'queued' : 'sent');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].text).toBe(agentText);
  expect(sent[0].to).toBe(direct ? peer.id : undefined);
  expect(sent[0].reply?.id).toBe(direct ? 'message-2' : undefined);
}

async function verifySent(page: Page, scenario: Case) {
  await enterChat(page, scenario);
  const bubble = page.locator('.lounge-message.is-own .lounge-bubble').filter({ hasText: agentText });
  await expect(bubble).toHaveCount(1);
  await expect(bubble).toBeInViewport();
  if (scenario.direct) await expect(bubble).toContainText(messages[1]);
  await capture(page, scenario.prefix + '-sent');
}

async function verifyRevoked(page: Page, host: Page, mode: Mode, sent: Frame[]) {
  if (mode === 'phone') await page.getByRole('button', { name: '聊天', exact: true }).click();
  const peerRow = page.locator('.lounge-person, .lounge-chat-row-main')
    .and(page.getByRole('button', { name: '与 小林 私聊', exact: true })).filter({ visible: true });
  await peerRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '删除这段私聊？' });
  await confirm.getByRole('button', { name: '删除', exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(peerRow).toHaveCount(0);
  const read = await operation(host, 'lounge', { action: 'read', before: 3, after: 3 });
  expect(read).toEqual({ status: 'unavailable' });
  const send = await operation(host, 'lounge', { action: 'send', text: '应被拒绝', replyToReference: false });
  expect(send).toEqual({ status: 'unavailable' });
  expect(sent).toHaveLength(1);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) test.describe(mode + (dark ? ' dark' : ' light'), () => {
    const viewport = mode === 'phone' ? { width: 393, height: 852 }
      : dark ? { width: 980, height: 780 } : { width: 1360, height: 890 };
    test.use({ hasTouch: true, isMobile: mode === 'phone', viewport });
    test('references Online Chat, reads scoped context and honors send access', async ({ page }) => {
      const scenario = { mode, dark, direct: dark, write: mode !== 'web' || dark,
        prefix: mode + (dark ? '-dark-history' : '-light-group') };
      const { sent, beforeOpen } = lounge(page, scenario);
      await withChat(page, mode, { dark, beforeOpen }, async host => {
        await submit(page, host, scenario);
        expect(sent).toEqual([]);
        await exerciseAgent(host, scenario, sent);
        if (scenario.write) await verifySent(page, scenario);
        if (scenario.direct) await verifyRevoked(page, host, mode, sent);
        return 'sent';
      });
    });
  });
}
