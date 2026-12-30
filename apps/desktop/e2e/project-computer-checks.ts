import { expect, type Page } from '@playwright/test';
import { checkProjectReview } from './project-computer-review';
import { checkBrowsingOutsideProject, selectStorefront } from './project-computer-files';
import { assertSurfaceReadable } from './chat-surface-theme-checks';
import { checkPickerCaret, scrollPicker, waitForPicker } from '../../../shared/testing/phonePicker.mts';
import type {} from './project-computer-host';
import type {} from './local-agent-host';

const viewer = '00000000-0000-4000-8000-000000000001';
async function computer(page: Page, socket: string, agent: boolean, many: boolean) {
  const pc = await page.context().newPage();
  // The host imports the desktop transport before its in-page native fixture finishes initializing.
  await pc.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: {} }));
  pc.on('pageerror', error => console.log('Fixture page error', error.message));
  pc.on('console', message => { if (message.type() === 'error') console.log('Fixture error', message.text()); });
  const id = agent ? 'computer-one' : viewer;
  const role = agent ? 'projectAgent' : 'projectTarget';
  await pc.goto(`/e2e/local-agent-host.html?role=desktop&demo&transportVersion=2&${role}&device=${id}&socket=${socket}`
    + (many ? '&manyProjects&blocked=true' : ''));
  await expect(pc.locator('#status')).toHaveText('registered', { timeout: 30_000 });
  return pc;
}

type Scenario = { local: boolean; dark: boolean; font: number; engine: 'Codex' | 'Claude' | 'Gemini' };

type Capture = (name: string) => Promise<unknown>;

function projectMenu(page: Page, local: boolean) {
  const host = page.getByRole('button', { name: /^切换主机：/ });
  const modeButton = page.locator(`[data-agent-for="${local ? '' : viewer}"]:visible`);
  const menu = page.getByRole('menu', { name: '选择运行 Agent 的电脑' });
  const office = menu.getByRole('menuitemradio', { name: /Office PC/ });
  const selector = page.locator('.cli-gui-engine:visible');
  const more = page.getByRole('button', { name: '更多项目选项' });
  const dialog = page.getByRole('dialog', { name: /在 Windows 工作站 上选择项目/ });
  const bound = page.getByRole('button', { name: '选择远程项目', exact: true }).filter({ hasText: 'storefront' });
  const closeMore = async () => {
    if (await more.isVisible() && await more.getAttribute('aria-expanded') === 'true') await more.click();
  };
  return { host, modeButton, menu, office, selector, more, dialog, bound, closeMore };
}

async function startSelection(page: Page, options: { local: boolean; many: boolean; capture: Capture }) {
  const { local, many, capture } = options;
  const { host, modeButton, menu, office, selector } = projectMenu(page, local);
  if (!local) {
    await host.click();
    await page.getByRole('menuitemradio', { name: /Office PC/ }).getByText('Office PC').click();
    await expect(menu).toHaveCount(0);
    await expect(selector).toContainText('Codex GUI', { timeout: 30_000 });
    await expect(host).toHaveAccessibleName('切换主机：Office PC');
    await expect(page.getByRole('button', { name: '项目电脑', exact: true })).toHaveCount(0);
    await host.click();
    const active = page.locator('[data-agent-for="computer-one"]:visible');
    await waitForPicker(active);
    await active.click();
    await expect(office).toHaveAttribute('aria-checked', 'true');
    await office.click();
    await expect(host).toHaveAccessibleName('切换主机：Office PC');
    await expect(menu).toBeHidden();
  }
  await host.click();
  await waitForPicker(modeButton);
  await expect(modeButton).toHaveText('本地');
  await assertSurfaceReadable(modeButton);
  await capture('hosts');
  await modeButton.locator('span').click();
  await expect(office).toBeEnabled();
  const own = menu.getByRole('menuitemradio').first();
  await expect(own).toHaveAccessibleName(local ? /^本机/ : /Windows 工作站/);
  await expect(own).toHaveAttribute('aria-checked', 'true');
  await expect(own).toContainText('本地');
  await expect(menu.getByRole('menuitemradio', { name: /Offline PC/ })).toBeDisabled();
  await expect(menu.getByRole('menuitemradio', { name: /Home PC/ })).toBeDisabled();
  await expect(menu).not.toContainText('Pixel');
  const search = page.getByRole('textbox', { name: '搜索主机' });
  await capture('computers');
  await scrollPicker(page, menu);
  expect(await menu.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(many);
  expect(await menu.evaluate(el => Math.round(el.parentElement!.getBoundingClientRect().right
    - el.getBoundingClientRect().right))).toBe(0);
  if (many) await capture('last');
  await checkPickerCaret(office, search);
  await search.fill('Office');
  await search.press('ArrowDown');
  await expect(office).toBeFocused();
  await office.press('Escape');
  await expect(modeButton).toBeFocused();
  await modeButton.locator('svg').click();
  await office.click();
}

async function checkReselection(page: Page, local: boolean, capture: Capture) {
  const { host, modeButton, office, dialog, more, bound } = projectMenu(page, local);
  await host.click();
  await waitForPicker(modeButton);
  await expect(modeButton).toHaveText('远程');
  await assertSurfaceReadable(modeButton);
  await capture('remote');
  await modeButton.locator('span').click();
  await expect(office).toHaveAttribute('aria-checked', 'true');
  await office.click();
  await expect(page.locator('.pe-footer input')).toHaveValue('F:/projects/storefront');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeHidden();
  if (await more.isVisible() && !await bound.isVisible()) await more.click();
  await expect(bound).toBeEnabled();
}

async function checkDirectClick(page: Page, local: boolean, capture: Capture) {
  const { host, modeButton, menu, bound } = projectMenu(page, local);
  await page.getByRole('button', { name: '关闭终端 1', exact: true }).click();
  await host.click();
  await waitForPicker(modeButton);
  await expect(modeButton).toHaveText('远程');
  const row = page.getByRole('menuitemradio', { name: local ? /^本地/ : /Office PC/ });
  await row.locator('svg').first().click();
  await expect(menu).toHaveCount(0);
  await expect(host).toHaveAccessibleName(local ? '切换主机：本地' : '切换主机：Office PC');
  await expect(bound).toBeHidden();
  await host.click();
  await waitForPicker(modeButton);
  await expect(modeButton).toHaveText('本地');
  await expect(row).toHaveAttribute('aria-checked', 'true');
  await capture('direct');
}

export async function checkProjectComputer(page: Page, endpoint: string, { local, dark, font, engine }: Scenario) {
  const codex = engine === 'Codex';
  const mode = local ? 'local' : 'remote';
  const name = engine === 'Claude' ? '' : engine.toLowerCase() + '-';
  const prefix = `${name}${mode}-${dark ? 'dark' : 'light'}-${font}`;
  const capture = (name: string) => page.screenshot({
    path: `../../.codex-tmp/project-computer/screenshots/${prefix}-${name}.png`,
    animations: 'disabled', caret: 'initial',
  });
  const socket = encodeURIComponent(endpoint);
  const many = dark !== (font === 20);
  const target = await computer(page, socket, false, many);
  const agent = await computer(page, socket, true, many);
  await page.exposeFunction('runAgentCommand', async (request: { ticket: string; deviceId: string }) => {
    expect(request.deviceId).toBe('computer-one');
    await agent.evaluate(ticket => window.remoteAgentHost.run(ticket), request.ticket);
  });
  await page.bringToFront();
  await page.setViewportSize({ width: font === 14 ? 1430 : 990, height: 930 });
  await page.goto(`/e2e/remote-gui-harness.html?settings&transportVersion=2&localAgent`
    + (local ? '&projectViewer' : '&projectRemote') + (many ? '&moreHosts' : '')
    + `&socket=${socket}&font=${font}`
    + (dark ? '&dark' : ''));
  const { selector, more, dialog, bound, closeMore } = projectMenu(page, local);
  await startSelection(page, { local, many, capture });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await selectStorefront(dialog);
  await capture('folder');
  await dialog.getByRole('button', { name: '选择文件夹' }).click();
  await expect(dialog).toBeHidden();
  await expect(selector).toContainText('Codex GUI', { timeout: 30_000 });
  if (!codex) {
    await selector.click();
    await page.getByRole('menuitem', { name: engine + ' GUI' }).click();
    await expect(selector).toContainText(engine + ' GUI');
  }
  if (font === 20) await expect(more).toBeVisible();
  if (await more.isVisible() && !await bound.isVisible()) await more.click();
  await expect(bound).toBeVisible();
  await expect(page.getByText('windows-main', { exact: true }).first()).toBeVisible();
  await assertSurfaceReadable(bound);
  await page.mouse.move(5, 5);
  await expect(page.getByRole('tooltip').filter({ hasNot: page.getByRole('dialog') })).toHaveCount(0);
  await capture('bound');
  await closeMore();
  await checkReselection(page, local, capture);
  const input = page.getByRole('textbox', { name: '聊天消息', exact: true });
  if (font === 20) {
    if (dark) await input.focus();
    else await input.click();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
  }
  await input.fill('%README');
  const mentions = page.getByRole('menu', { name: '项目文件', exact: true });
  await expect(mentions.getByRole('menuitem', { name: /README.md/ }).first()).toBeVisible();
  await mentions.getByRole('menuitem', { name: /README.md/ }).first().click();
  await expect(mentions).toBeHidden();
  await input.fill('检查 storefront 的 README，并在这台 Windows 电脑上验证修改。');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  const key = 'remoteai-project://' + viewer + '/F:/projects/storefront';
  if (codex) {
    await expect.poll(() => agent.evaluate(() =>
      window.projectFixture.operations.find(op => op.operation === 'start'))).toMatchObject({ cwd: key });
    await expect.poll(() => agent.evaluate(() =>
      window.projectFixture.operations.find(op => op.operation === 'send')))
      .toMatchObject({ attachments: [{ name: 'README.md', path: key + '/README.md' }] });
    expect(await agent.evaluate(() =>
      window.projectFixture.calls.some(entry => entry.action === 'create'))).toBe(false);
  } else {
    await expect.poll(() => agent.evaluate(() =>
      window.projectFixture.calls.find(entry => entry.action === 'create')))
      .toMatchObject({ engine: engine.toLowerCase(), cwd: key });
    await expect(page.getByText(/已经检查现有代码/).first()).toBeVisible();
  }
  if (await more.isVisible() && !await bound.isVisible()) await more.click();
  await expect(bound).toBeDisabled();
  await closeMore();
  const prompt = page.getByText('文件修改', { exact: true }).first();
  await expect(prompt).toBeVisible();
  await expect(page.locator('.chat-approval pre').first()).toContainText('+ npm run dev');
  await assertSurfaceReadable(page.locator('.chat-approval pre').first());
  await capture('chat');
  await page.getByRole('button', { name: '允许这一次', exact: true }).click();
  await expect(prompt).toBeHidden();
  if (font === 14) await checkProjectReview(page, { bound, engine, selector, capture });
  if (engine === 'Claude' && font === 14) {
    const calls = await agent.evaluate(() => window.projectFixture.calls
      .filter(entry => entry.action === 'setMode' || entry.action === 'editMessage'));
    expect(calls).toMatchObject([
      { action: 'setMode', engine: 'claude', mode: 'acceptEdits' },
      { action: 'editMessage', engine: 'claude', attachments: [{ name: 'README.md', path: key + '/README.md' }] },
    ]);
  }
  if (!codex) {
    expect(await agent.evaluate(() => window.projectFixture.calls.find(entry => entry.action === 'approve')))
      .toMatchObject({ engine: engine.toLowerCase(), actionId: engine === 'Gemini' ? 'proceed_once' : 'once:exact' });
    expect(await agent.evaluate(() => window.projectFixture.calls.find(entry => entry.action === 'send')))
      .toMatchObject({ attachments: [{ name: 'README.md', path: key + '/README.md' }] });
  }
  if (font === 14) {
    await page.getByRole('button', { name: '文件浏览', exact: true }).first().click();
    await page.getByRole('treeitem', { name: 'notes.txt', exact: true }).click({ timeout: 15_000 });
    const file = page.getByRole('textbox', { name: '文件内容', exact: true });
    await expect(file).toContainText('Windows project notes');
    await file.fill('Saved on Windows');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('已保存', { exact: true }).first()).toBeVisible();
    await capture('saved');
    if (codex) await checkBrowsingOutsideProject(page, capture);
    await page.getByRole('button', { name: '关闭详情抽屉', exact: true }).click();
  }
  if (font === 14) {
    expect(await target.evaluate(() => window.projectFixture.operations
      .find(op => op.operation === 'projectFileWrite')))
      .toMatchObject({ cwd: 'F:/projects/storefront', path: 'F:/projects/storefront/notes.txt',
        text: 'Saved on Windows' });
  }
  await page.getByRole('button', { name: '打开远程终端' }).click();
  await expect.poll(() => target.evaluate(() => window.projectFixture.operations
    .find(op => op.operation === 'guiTerminalOpen')))
    .toMatchObject({ cwd: 'F:/projects/storefront' });
  await expect(page.locator('.xterm-rows')).toContainText('Windows PowerShell', { timeout: 15_000 });
  await capture('terminal');
  const machine = await agent.evaluate(() => window.projectFixture.operations);
  expect(machine.some(op =>
    ['guiTerminalOpen', 'projectDirectories', 'projectFiles', 'projectFileWrite', 'guiTaskReview']
      .includes(String(op.operation)))).toBe(false);
  if (font === 14) await checkDirectClick(page, local, capture);
  await page.goto('about:blank');
  await agent.close(); await target.close();
}
