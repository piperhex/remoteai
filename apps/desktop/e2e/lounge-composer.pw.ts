import { expect, test, type Page } from '@playwright/test';
import { setupLounge } from './lounge-support';

async function openChat(page: Page, mode: string, narrow = false) {
  const mobile = mode === 'mobile';
  const web = mobile || mode === 'web';
  if (narrow) {
    const width = mobile ? 320 : web ? 900 : 1200;
    await page.setViewportSize({ width, height: web ? 760 : 680 });
    await page.addInitScript(() => {
      localStorage.setItem('codex-switch:global-font-size', '20');
      localStorage.setItem('codex-switch.web.theme.v1', 'dark');
    });
  } else if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const relay = await setupLounge(page, web);
  relay.groupReply('manual');
  const desktop = `/e2e/lounge-harness.html?mode=${mode}${narrow ? '&dark' : ''}`;
  await page.goto(web ? 'http://127.0.0.1:1486/web/' : desktop);
  await relay.ready();
  if (mobile) {
    await page.getByRole('tab', { name: '发现', exact: true }).click();
    await page.locator('.discovery-lounge').click();
    await page.getByRole('button', { name: '群聊', exact: true }).click();
  } else await page.getByRole('button', { name: '在线交流', exact: true }).click();
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  await expect(input).toBeVisible();
  await expect(page.getByText('请先登录', { exact: true })).toBeHidden();
  const button = page.locator('.lounge-send');
  const submit = () => mobile ? button.click() : input.press('Enter');
  return { relay, input, button, submit };
}

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  test(`${mode}: one submission per draft while the next IME composition spans acceptance`, async ({ page }) => {
    const { input, button, relay, submit } = await openChat(page, mode);
    const session = await page.context().newCDPSession(page);
    await input.fill('第一条');
    await submit();
    if (mode === 'mobile') await button.evaluate((node: HTMLButtonElement) => node.click());
    else await page.keyboard.press('Enter');
    await session.send('Input.imeSetComposition', { text: 'di', selectionStart: 2, selectionEnd: 2 });
    await expect.poll(() => relay.sent.map(message => message.text)).toEqual(['第一条']);
    await expect(input).toBeFocused();
    expect(await input.inputValue()).toBe('di');
    relay.acceptGroup(0);
    relay.echoGroup(0);
    await expect(page.locator('.lounge-message.is-own')).toHaveCount(1);
    await expect(input).toHaveValue('di');
    if (mode !== 'mobile') await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 13 });
    await session.send('Input.insertText', { text: '第二条' });
    await expect(input).toHaveValue('第二条');
    await expect(button).toBeEnabled();
    await page.screenshot({ path: `../../.codex-tmp/lounge-composer-${mode}-next.png`, caret: 'initial' });
    await submit();
    await expect.poll(() => relay.sent.map(message => message.text)).toEqual(['第一条', '第二条']);
    relay.acceptGroup(1);
    relay.echoGroup(1);
    await expect(page.locator('.lounge-message.is-own')).toHaveCount(2);
    await expect(input).toHaveValue('');
    await page.screenshot({ path: `../../.codex-tmp/lounge-composer-${mode}-sent.png`, caret: 'initial' });
  });

  test(`${mode}: retry a failed message without replacing the next draft`, async ({ page }) => {
    const { input, button, relay } = await openChat(page, mode);
    await input.fill('明天几点见？');
    await button.dblclick();
    await expect.poll(() => relay.sent.length).toBe(1);
    await expect(input).toHaveValue('');
    await page.keyboard.insertText('我可以早点到');
    relay.rejectGroup(0);
    const alert = page.locator('.lounge-composer [role=alert]');
    await expect(alert).toContainText('明天几点见？');
    await expect(input).toHaveValue('我可以早点到');
    await page.screenshot({ path: `../../.codex-tmp/lounge-composer-${mode}-retry.png`, caret: 'initial' });
    await alert.getByRole('button', { name: '重试' }).click();
    await expect.poll(() => relay.sent.map(message => message.text)).toEqual(['明天几点见？', '明天几点见？']);
    relay.acceptGroup(1);
    await expect(page.locator('.lounge-message.is-own')).toHaveCount(1);
    await expect(alert).toBeHidden();
    await expect(input).toHaveValue('我可以早点到');
    await button.click();
    await expect.poll(() => relay.sent.length).toBe(3);
    expect(relay.sent[2].text).toBe('我可以早点到');
    relay.acceptGroup(2);
    await expect(page.locator('.lounge-message.is-own')).toHaveCount(2);
  });

  test(`${mode}: rejecting a send during composition keeps the candidate and allows dismissal`, async ({ page }) => {
    const { input, relay, submit } = await openChat(page, mode, true);
    const session = await page.context().newCDPSession(page);
    const first = '请确认一下明天的会议时间和地点，有变化的话提前告诉我。';
    await input.fill(first);
    await submit();
    await session.send('Input.imeSetComposition', { text: 'haode', selectionStart: 5, selectionEnd: 5 });
    await expect.poll(() => relay.sent.length).toBe(1);
    relay.rejectGroup(0);
    const alert = page.locator('.lounge-composer [role=alert]');
    await expect(alert).toContainText(first);
    await expect(input).toHaveValue('haode');
    await session.send('Input.insertText', { text: '好的' });
    await expect(input).toHaveValue('好的');
    await expect(alert.getByRole('button', { name: '重试' })).toBeInViewport();
    const cancel = alert.getByRole('button', { name: '取消' });
    await expect(cancel).toBeInViewport();
    await expect(page.locator('.lounge-send')).toBeInViewport({ ratio: 1 });
    expect(await alert.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: `../../.codex-tmp/lounge-composer-${mode}-narrow.png`, caret: 'initial' });
    await cancel.click();
    await expect(alert).toBeHidden();
    await expect(input).toHaveValue('好的');
    await submit();
    await expect.poll(() => relay.sent.map(message => message.text)).toEqual([first, '好的']);
    relay.acceptGroup(1);
    await expect(page.locator('.lounge-message.is-own')).toHaveCount(1);
  });

  test(`${mode}: a double click in a private conversation sends only one copy`, async ({ page }) => {
    const { input, button, relay, submit } = await openChat(page, mode);
    relay.private('你好');
    if (mode === 'mobile') await page.getByRole('button', { name: /^聊天/ }).click();
    await page.getByRole('button', { name: '与 bob 私聊', exact: true }).filter({ visible: true }).click();
    await expect(page.locator('.lounge-message')).toContainText('你好');
    await input.fill('收到');
    await button.dblclick();
    await expect(input).toHaveValue('');
    await expect(page.locator('.lounge-message.is-own')).toHaveCount(1);
    await page.keyboard.insertText('马上到');
    await submit();
    await expect(page.locator('.lounge-message.is-own')).toHaveCount(2);
    await expect.poll(() => relay.sent.map(message => [message.to, message.text]))
      .toEqual([['bob', '收到'], ['bob', '马上到']]);
    await expect(input).toHaveValue('');
    await page.screenshot({ path: `../../.codex-tmp/lounge-composer-${mode}-private.png`, caret: 'initial' });
  });
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode}: Enter never sends a candidate or a key repeat and Shift+Enter inserts a line`, async ({ page }) => {
    const { input, relay, submit } = await openChat(page, mode);
    await input.fill('你好');
    for (const flags of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      await input.dispatchEvent('keydown', { key: 'Enter', ...flags });
    }
    await input.press('Shift+Enter');
    await page.keyboard.insertText('收到');
    await expect(input).toHaveValue('你好\n收到');
    expect(relay.sent).toHaveLength(0);
    await submit();
    await expect.poll(() => relay.sent.length).toBe(1);
    expect(relay.sent[0].text).toBe('你好\n收到');
    await input.fill('你好\n收到');
    relay.acceptGroup(0);
    await expect(page.locator('.lounge-send')).toBeEnabled();
    await expect(input).toHaveValue('你好\n收到');
    await submit();
    await expect.poll(() => relay.sent.length).toBe(2);
    expect(relay.sent[1].id).not.toBe(relay.sent[0].id);
    relay.acceptGroup(1);
    await expect(page.locator('.lounge-message.is-own')).toHaveCount(2);
  });
}
