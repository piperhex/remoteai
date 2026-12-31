import { expect, type Locator, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { checkHostPickerAlignment, checkPickerCaret, openDeviceDisconnect, scrollPicker, waitForPicker }
  from '../../../shared/testing/phonePicker.mts';
import type {} from './local-agent-host';
import type {} from './remote-gui-native-fixture';

const trigger = (page: Page) => page.getByRole('button', { name: /^切换主机：/ });
const localEntry = (page: Page) => page.getByRole('menuitem', { name: /^本地/ });
const submenu = (page: Page) => page.getByRole('menu', { name: '选择运行 Agent 的电脑' });
const office = (page: Page) => submenu(page).getByRole('menuitemradio', { name: /Office PC/ });
const home = (page: Page) => submenu(page).getByRole('menuitemradio', { name: /^本机/ });
const setting = (page: Page) => page.getByRole('switch', { name: '在本地使用其他电脑的 Agent' });
const capture = (page: Page, name: string) => page.screenshot({
  path: `../../.codex-tmp/local-agent/screenshots/${name}.png`, animations: 'disabled', caret: 'initial',
});

async function settings(page: Page) {
  await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
  await page.getByRole('button', { name: 'Agent Hub 设置', exact: true }).click();
  await page.getByRole('tab', { name: '消息发送', exact: true }).click();
  await expect(setting(page)).toBeEnabled();
}

async function close(page: Page) {
  const dialog = page.getByRole('dialog', { name: /Agent Hub 设置/ });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function openLocal(page: Page) {
  await trigger(page).click();
  await waitForPicker(localEntry(page));
  await localEntry(page).click();
  await waitForPicker(home(page));
}

export async function checkLocalAgentMenu(page: Page, endpoint: string, view: { dark: boolean; font: number }) {
  const prefix = `local-${view.dark ? 'dark' : 'light'}-${view.font}`;
  await page.setViewportSize({ width: view.font === 14 ? 1360 : 910, height: view.font === 14 ? 900 : 760 });
  await page.goto(`/e2e/remote-gui-harness.html?settings&localAgent&moreHosts&phoneChats&font=${view.font}`
    + `${view.dark ? '&dark' : ''}&socket=${encodeURIComponent(endpoint)}`);
  await trigger(page).click();
  const before = page.getByRole('menuitemradio', { name: /^本地/ });
  await waitForPicker(before);
  await expect(before).toHaveAttribute('aria-checked', 'true');
  await expect(localEntry(page)).toHaveText('本地');
  await expect(page.locator('[data-agent-for="computer-one"]')).toHaveText('本地');
  await expect(page.getByRole('menuitemradio', { name: /Offline PC/ })).toContainText('离线');
  await expect(page.locator('[data-agent-for="offline"]')).toHaveCount(0);
  await checkHostPickerAlignment(page.getByRole('menu', { name: '主机列表' }));
  await capture(page, prefix + '-default');
  await before.click();
  await expect(submenu(page)).toHaveCount(0);
  await settings(page);
  await expect(setting(page)).toBeChecked();
  await capture(page, prefix + '-setting-on');
  await setting(page).click();
  await expect(setting(page)).not.toBeChecked();
  await capture(page, prefix + '-setting-off');
  await close(page);
  await page.reload();
  await trigger(page).click();
  await waitForPicker(before);
  await expect(localEntry(page)).toHaveCount(0);
  await capture(page, prefix + '-disabled');
  await before.click();
  await settings(page);
  await expect(setting(page)).not.toBeChecked();
  await setting(page).click();
  await expect(setting(page)).toBeChecked();
  await close(page);
  await page.reload();
  await trigger(page).click();
  await waitForPicker(localEntry(page));
  await expect(page.getByRole('menuitem', { name: /Pixel 9/ }).first()).toBeVisible();
  await capture(page, prefix + '-first');
  await localEntry(page).press('ArrowRight');
  await expect(home(page)).toBeFocused();
  await expect(home(page)).toHaveAttribute('aria-checked', 'true');
  await expect(office(page)).toBeEnabled();
  await expect(submenu(page).getByRole('menuitemradio', { name: /Home PC/ })).toBeDisabled();
  await expect(submenu(page).getByRole('menuitemradio', { name: /Offline PC/ })).toBeDisabled();
  await expect(submenu(page)).not.toContainText('Pixel');
  await capture(page, prefix + '-second');
  if (view.dark && view.font === 20) await checkLanguages(page, prefix);
  await scrollPicker(page, submenu(page));
  await checkMenuTrack(page, true);
  await expect(submenu(page).getByText('Studio 22', { exact: true })).toBeInViewport();
  await capture(page, prefix + '-last');
  await checkSearch(page, prefix);
  await trigger(page).click();
  const other = page.locator('[data-agent-for="computer-two"]:visible');
  await waitForPicker(other);
  await other.click();
  const own = submenu(page).getByRole('menuitemradio').first();
  await expect(own).toContainText('Home PC');
  await expect(own).toContainText('本地');
  await expect(own).toBeEnabled();
  await expect(office(page)).toBeDisabled();
  await expect(office(page)).not.toContainText('远程命令未开启');
  await expect(page.getByText('请选择在线电脑，并在两台电脑上启用远程命令。')).toHaveCount(1);
  await capture(page, prefix + '-unavailable');
  await own.press('Escape');
  await expect(other).toBeFocused();
  await other.press('ArrowUp');
  await expect(page.getByRole('menuitemradio', { name: /Office PC/ })).toBeFocused();
}

async function checkMenuTrack(page: Page, overflow: boolean) {
  // Chromium can report a styled pseudo-element even while painting the native scrollbar.
  const track = await submenu(page).evaluate(node => ({
    width: node.offsetWidth - node.clientWidth,
    right: Math.round(node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right),
    buttons: getComputedStyle(node, '::-webkit-scrollbar-button').display,
    color: getComputedStyle(node).scrollbarColor,
  }));
  expect(track).toEqual({ width: overflow ? 8 : 0, right: 0, buttons: 'none', color: 'auto' });
}

async function checkLanguages(page: Page, prefix: string) {
  const shared = fileURLToPath(new URL('../../../shared/', import.meta.url)).replaceAll('\\', '/');
  for (const language of ['en', 'ru', 'ja', 'zh'] as const) {
    const labels = await page.evaluate(async ([root, locale]) => {
      const { setGuiLanguage, uiText }: typeof import('../../../shared/localization/uiText') =
        await import(root + 'localization/uiText.ts');
      const { saveGlobalFontSize, MAX_FONT_SIZE }: typeof import('../../../shared/appearance/fontSize') =
        await import(root + 'appearance/fontSize.ts');
      saveGlobalFontSize(locale === 'ru' ? MAX_FONT_SIZE : 20);
      setGuiLanguage(locale);
      return { title: uiText('client.localAgent.choose'), local: uiText('client.git.local'),
        reason: uiText('client.localAgent.unavailable'),
        status: uiText('client.mobile.notConnected') };
    }, [`/@fs/${shared}`, language] as const);
    const list = page.getByRole('menu', { name: labels.title });
    const unavailable = list.getByRole('menuitemradio', { name: /Home PC/ });
    await expect(unavailable).toHaveAccessibleDescription(`${labels.reason} · ${labels.status}`);
    expect(await list.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const name = unavailable.getByText('Home PC', { exact: true });
    await expect(name).toBeInViewport();
    expect(await name.evaluate(node => node.clientHeight <= Math.ceil(parseFloat(getComputedStyle(node).lineHeight))))
      .toBe(true);
    await capture(page, prefix + '-' + language);
    await list.getByRole('menuitemradio').first().press('Escape');
    const mode = page.locator('[data-agent-for=""]:visible');
    await expect(mode).toHaveText(labels.local);
    await expect(mode).toBeFocused();
    await expectSingleLineMode(mode);
    await mode.press('ArrowRight');
    await expect(list.getByRole('menuitemradio').first()).toBeFocused();
  }
}

async function expectSingleLineMode(mode: Locator) {
  const dimensions = await mode.evaluate(button => {
    const label = button.querySelector('span')!;
    const panel = button.closest('[role="menu"]')!.parentElement!;
    return { width: panel.offsetWidth, lines: label.offsetHeight / parseFloat(getComputedStyle(label).lineHeight) };
  });
  expect(dimensions.width).toBeLessThanOrEqual(400);
  expect(dimensions.lines).toBeCloseTo(1, 1);
}

async function checkSearch(page: Page, prefix: string) {
  const field = page.getByRole('textbox', { name: '搜索主机' });
  await checkPickerCaret(office(page), field);
  await expect(office(page)).toHaveCount(0);
  await field.fill('Office');
  await expect(office(page)).toBeVisible();
  await expect(submenu(page).getByRole('menuitemradio')).toHaveCount(1);
  expect(await submenu(page).evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  await checkMenuTrack(page, false);
  await capture(page, prefix + '-search');
  await field.press('Escape');
  await expect(localEntry(page)).toBeFocused();
  await localEntry(page).click();
  await expect(home(page)).toBeVisible();
  await home(page).press('ArrowLeft');
  await expect(localEntry(page)).toBeFocused();
  await localEntry(page).press('Escape');
  await expect(trigger(page)).toBeFocused();
}

async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: '聊天消息', exact: true }).fill(text);
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
}

async function edit(host: Page) {
  await host.evaluate(async () => {
    const thread = window.chatTest.demoState().threads[0];
    const turn = thread.turns!.at(-1)!;
    const params = { threadId: thread.id, turnId: turn.id };
    const changes = [
      { path: 'src/slow.ts', kind: { type: 'update' },
        diff: '@@ -1 +1,2 @@\n-const retries = 1;\n+const retries = 3;\n+const delay = 500;\n' },
      { path: 'test/slow.test.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-check(1);\n+check(3);\n' },
    ];
    await window.chatTest.emitEvent({ method: 'item/completed', params: { ...params,
      item: { id: 'remote-edit', type: 'fileChange', status: 'completed', changes } } });
    // The demo stream owns the initial turn. Subsequent events now update its replacement.
    if (turn !== thread.turns!.at(-1)) turn.status = 'completed';
    const diff = changes.map(file => `diff --git a/${file.path} b/${file.path}\n--- a/${file.path}\n`
      + `+++ b/${file.path}\n${file.diff}`).join('');
    await window.chatTest.emitEvent({ method: 'turn/diff/updated', params: { ...params, diff } });
  });
}

const answer = '已将重试次数调整为 3 次，并补充了相应测试。';

async function complete(host: Page) {
  await host.evaluate(async text => {
    const thread = window.chatTest.demoState().threads[0];
    const turn = thread.turns!.at(-1)!;
    const reply = turn.items.find(item => item.type === 'agentMessage')!;
    await window.chatTest.emitEvent({ method: 'item/completed', params: {
      threadId: thread.id, turnId: turn.id, item: { ...reply, text },
    } });
    window.chatTest.setSidebar('complete');
  }, answer);
}

async function checkSummary(page: Page, name: string, paged = false) {
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  const summary = page.getByRole('region', { name: '本轮修改', exact: true });
  await expect(summary).toContainText('已编辑 2 个文件');
  await expect(summary.locator('li')).toHaveCount(2);
  await expect(summary.locator('li').filter({ hasText: 'slow.ts' })).toContainText('+2−1');
  await expect(summary.locator('li').filter({ hasText: 'slow.test.ts' })).toContainText('+1−1');
  await capture(page, name);
  await summary.getByRole('button', { name: /查看 .*slow\.ts 的差异/ }).click();
  const panel = page.getByRole('dialog', { name: '文件更改详情' });
  await expect(panel).toContainText('const retries = 1;');
  if (paged) {
    await expect(panel).not.toContainText('const delay = 500;');
    await panel.getByRole('button', { name: '加载更多', exact: true }).click();
  }
  await expect(panel).toContainText('const delay = 500;');
  await capture(page, name + '-diff');
  await page.getByRole('button', { name: '关闭详情抽屉' }).click();
  await expect(panel).toBeHidden();
  await summary.getByRole('button', { name: /查看 .*slow\.test\.ts 的差异/ }).click();
  await expect(panel).toContainText('check(1);');
  await expect(panel).toContainText('check(3);');
  await capture(page, name + '-test-diff');
  await page.getByRole('button', { name: '关闭详情抽屉' }).click();
  await expect(panel).toBeHidden();
}

async function agentHost(page: Page, socket: string, relay: boolean) {
  const host = await page.context().newPage();
  await host.goto('/e2e/local-agent-host.html?role=desktop&demo&device=computer-one&title=重试策略'
    + `&blocked=${relay}&socket=${socket}`);
  await expect(host.locator('#status')).toHaveText('registered', { timeout: 30_000 });
  const tickets: string[] = [];
  await page.exposeFunction('runAgentCommand', async (request: { ticket: string; deviceId: string }) => {
    expect(request).toEqual({ deviceId: 'computer-one', ticket: expect.any(String),
      identity: { userId: 'owner', baseUrl: 'https://fixture.test' } });
    expect(tickets).not.toContain(request.ticket);
    tickets.push(request.ticket);
    await host.evaluate(ticket => window.remoteAgentHost.run(ticket), request.ticket);
  });
  await page.bringToFront();
  return host;
}

async function checkLinkedAgent(page: Page, prefix: string) {
  await openLocal(page);
  await expect(office(page)).toHaveAttribute('aria-checked', 'true');
  await expect(home(page)).toHaveAttribute('aria-checked', 'false');
  await capture(page, prefix + '-selected');
  for (const gesture of ['click', 'touch'] as const) {
    const disconnect = await openDeviceDisconnect(office(page), gesture);
    await expect(disconnect).toBeVisible();
    await capture(page, prefix + '-' + gesture);
    await page.getByRole('textbox', { name: '搜索主机' }).click();
    await expect(disconnect).toBeHidden();
  }
  await office(page).click();
}

export async function checkLocalAgent(page: Page, endpoint: string, relay: boolean) {
  const prefix = relay ? 'remote-dark' : 'remote-light';
  const socket = encodeURIComponent(endpoint);
  const host = await agentHost(page, socket, relay);
  await page.setViewportSize({ width: relay ? 1180 : 1440, height: 930 });
  await page.goto('/e2e/remote-gui-harness.html?settings&localAgent&socket=' + socket + (relay ? '&dark&font=20' : ''));
  await settings(page);
  if (relay) await page.getByRole('switch', { name: '待发送', exact: true }).click();
  await expect(setting(page)).toBeChecked();
  await close(page);
  await openLocal(page);
  await office(page).click();
  const thread = page.getByRole('button', { name: '重试策略', exact: true });
  await expect(thread).toBeVisible({ timeout: 30_000 });
  await thread.click();
  await expect(page.locator('.chat-connection-status')).toContainText(relay ? 'Relay' : 'P2P');
  await expect(trigger(page)).toHaveAttribute('aria-label', '切换主机：本地 · Office PC');
  await trigger(page).click();
  await waitForPicker(localEntry(page));
  await expect(localEntry(page)).toHaveText('远程');
  await capture(page, prefix + '-agent');
  await localEntry(page).press('Escape');
  await checkLinkedAgent(page, prefix);
  await send(page, '请完善 slow 模块的重试策略和测试。');
  await expect.poll(() => host.evaluate(() => window.remoteAgentHost.received))
    .toContain(relay ? 'send' : 'queueEnqueue');
  await expect(page.getByText(/处理中…/).first()).toBeVisible();
  await edit(host);
  const pill = page.locator('.chat-changes-pill');
  await expect(pill).toHaveText('已编辑 2 个文件+3−2');
  await capture(page, prefix + '-running');
  await pill.click();
  await expect(page.getByRole('dialog', { name: '文件更改详情' })).toContainText('const retries = 3;');
  await page.getByRole('button', { name: '关闭详情抽屉' }).click();
  await complete(host);
  await expect(pill).toHaveCount(0);
  await checkSummary(page, prefix + '-completed');
  await openLocal(page);
  await home(page).click();
  await expect(page.getByRole('textbox', { name: '本机草稿' })).toHaveValue('Local unsent draft');
  if (relay) await host.evaluate(() => window.remoteAgentHost.archiveReview());
  await openLocal(page);
  await office(page).click();
  await expect(thread).toBeVisible({ timeout: 30_000 });
  await thread.click();
  await checkSummary(page, prefix + '-history', relay);
  if (relay) {
    const reads = await host.evaluate(() => window.remoteAgentHost.reviewRequests);
    expect(reads.some(request => request.file === 0 && Number(request.offset) > 0)).toBe(true);
  }
  await checkTerminal(page, host, prefix);
  await checkApprovalAndDisable(page, host, prefix);
}

async function checkTerminal(page: Page, host: Page, prefix: string) {
  await page.getByRole('button', { name: '打开远程终端' }).click();
  const output = page.locator('.xterm-rows');
  await expect(output).toContainText('Remote shell ready');
  const input = page.locator('.xterm-helper-textarea');
  await input.fill('echo remote-agent');
  await input.press('Enter');
  await expect(output).toContainText('echo remote-agent');
  await capture(page, prefix + '-terminal');
  await page.getByRole('button', { name: '关闭终端 1', exact: true }).click();
  await expect.poll(() => host.evaluate(() => window.remoteAgentHost.received)).toContain('guiTerminalClose');
  const calls = await host.evaluate(() => window.remoteAgentHost.received);
  expect(calls).toContain('guiTerminalOpen');
  expect(calls).toContain('guiTerminalWrite');
  expect(calls).not.toContain('guiTerminalRead');
  expect(await page.evaluate(() => window.remoteGuiFixture.commands.filter(cmd => cmd.startsWith('codex_gui_terminal'))))
    .toEqual([]);
}

async function checkApprovalAndDisable(page: Page, host: Page, prefix: string) {
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await send(page, 'approval');
  await expect.poll(() => host.evaluate(() => window.remoteAgentHost.received)).toContain('start');
  const pending = page.getByRole('button', { name: '允许这一次', exact: true });
  await expect(pending).toBeVisible();
  await capture(page, prefix + '-new-approval');
  await pending.click();
  await expect.poll(() => host.evaluate(() => window.remoteAgentHost.received)).toContain('respond');
  const calls = await host.evaluate(() => window.remoteAgentHost.received);
  expect(calls.filter(key => key === 'start')).toHaveLength(1);
  expect(await host.evaluate(() => window.chatTest.demoState().threads.at(-1)?.preview)).toBe('approval');
  expect(calls.filter(key => key === 'send' || key === 'queueEnqueue')).toHaveLength(2);
  expect(await page.evaluate(() => window.remoteGuiFixture.commands.includes('codex_gui_request'))).toBe(false);
  await settings(page);
  await expect(setting(page)).toBeChecked();
  await capture(page, prefix + '-settings');
  await setting(page).click();
  await expect(page.getByRole('textbox', { name: '本机草稿' })).toBeVisible();
  await trigger(page).click();
  await expect(page.getByRole('menuitemradio', { name: /^本地/ })).toBeVisible();
  await expect(localEntry(page)).toHaveCount(0);
}
