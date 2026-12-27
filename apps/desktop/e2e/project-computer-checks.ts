import { expect, type Page } from '@playwright/test';
import { assertSurfaceReadable } from './chat-surface-theme-checks';
import { checkPickerCaret, scrollPicker } from '../../../shared/testing/phonePicker.mts';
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

type Scenario = { local: boolean; dark: boolean; font: number; engine: 'Codex' | 'Claude' };

export async function checkProjectComputer(page: Page, endpoint: string, { local, dark, font, engine }: Scenario) {
  const codex = engine === 'Codex';
  const mode = local ? 'local' : 'remote';
  const prefix = `${codex ? 'codex-' : ''}${mode}-${dark ? 'dark' : 'light'}-${font}`;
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
  await page.addInitScript(() => localStorage.setItem('test-local-agents', 'true'));
  await page.goto(`/e2e/remote-gui-harness.html?settings&transportVersion=2&projectViewer&localAgent`
    + `&socket=${socket}&font=${font}`
    + (dark ? '&dark' : ''));
  await page.getByRole('button', { name: /^切换主机：/ }).click();
  if (local) await page.getByRole('menuitem', { name: /^本地/ }).click();
  await page.getByRole('menuitemradio', { name: /Office PC/ }).click();
  const selector = page.locator('.cli-gui-engine:visible');
  await expect(selector).toContainText('Codex GUI', { timeout: 30_000 });
  if (!codex) {
    await selector.click();
    await page.getByRole('menuitem', { name: 'Claude GUI' }).click();
    await expect(selector).toContainText('Claude GUI');
  }
  const more = page.getByRole('button', { name: '更多项目选项' });
  const trigger = page.getByRole('button', { name: '项目电脑', exact: true });
  const open = async () => {
    if (await more.isVisible() && !await trigger.isVisible()) await more.click();
    await trigger.click({ timeout: 10_000 });
  };
  await open();
  const menu = page.getByRole('menu', { name: '项目电脑' });
  const windows = menu.getByRole('menuitemradio', { name: /Windows 工作站/ });
  await expect(windows).toBeEnabled({ timeout: 15_000 });
  await expect(menu.getByRole('menuitemradio', { name: /Office PC/ })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitemradio', { name: /MacBook/ })).toBeDisabled();
  await expect(menu.getByRole('menuitemradio', { name: /^Linux/ })).toBeDisabled();
  await expect(menu).not.toContainText('Pixel');
  const search = page.getByRole('textbox', { name: '搜索主机' });
  await expect(search).toBeFocused();
  await capture('computers');
  await scrollPicker(page, menu);
  expect(await menu.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(many);
  expect(await menu.evaluate(el => Math.round(el.parentElement!.getBoundingClientRect().right
    - el.getBoundingClientRect().right))).toBe(0);
  if (many) await capture('last');
  await checkPickerCaret(windows, search);
  await search.fill('Windows');
  await search.press('ArrowDown');
  await expect(windows).toBeFocused();
  await windows.press('Escape');
  await expect(trigger).toBeFocused();
  await open();
  await windows.click();
  const dialog = page.getByRole('dialog', { name: /在 Windows 工作站 上选择项目/ });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  const folder = page.getByRole('option', { name: /storefront/ }).first();
  await expect(folder).toBeVisible({ timeout: 30_000 });
  await folder.click();
  await capture('folder');
  await dialog.getByRole('button', { name: '选择文件夹' }).click();
  await expect(dialog).toBeHidden();
  const bound = page.getByRole('button', { name: '项目 · Windows 工作站', exact: true });
  if (await more.isVisible() && !await bound.isVisible()) await more.click();
  await expect(bound).toBeVisible();
  await expect(page.getByText('windows-main', { exact: true }).first()).toBeVisible();
  await assertSurfaceReadable(bound);
  await capture('bound');
  await bound.click();
  await windows.click();
  await expect(page.locator('.pe-footer input')).toHaveValue('F:/projects/storefront');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeHidden();
  if (await more.isVisible() && !await bound.isVisible()) await more.click();
  await expect(bound).toBeEnabled();
  const input = page.getByRole('textbox', { name: '聊天消息', exact: true });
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
      .toMatchObject({ engine: 'claude', cwd: key });
    await expect(page.getByText(/已经检查现有代码/).first()).toBeVisible();
  }
  if (await more.isVisible() && !await bound.isVisible()) await more.click();
  await expect(bound).toBeDisabled();
  const prompt = page.getByText('文件修改', { exact: true }).first();
  await expect(prompt).toBeVisible();
  await expect(page.locator('.chat-approval pre').first()).toContainText('+ npm run dev');
  await assertSurfaceReadable(page.locator('.chat-approval pre').first());
  await capture('chat');
  await page.getByRole('button', { name: '允许这一次', exact: true }).click();
  await expect(prompt).toBeHidden();
  if (codex && font === 14) {
    await expect(page.getByText(/已编辑 1 个文件/).first()).toBeVisible({ timeout: 12_000 });
    await page.getByRole('button', { name: '新对话', exact: true }).first().click();
    await expect(bound).toBeHidden();
    await page.getByText('检查 storefront 项目', { exact: true }).first().click();
    await expect(bound).toBeDisabled({ timeout: 12_000 });
    await expect(page.getByText(/已编辑 1 个文件/).first()).toBeVisible({ timeout: 12_000 });
    await capture('restored');
    await page.getByRole('button', { name: '验收结果', exact: true }).first().click();
    const panel = page.locator('.chat-review-panel');
    await expect(panel).toContainText('windows-ci', { timeout: 15_000 });
    await expect(panel.getByRole('button', { name: '预览恢复' })).toHaveCount(0);
    await capture('checks');
    await page.getByRole('button', { name: '关闭详情抽屉', exact: true }).click();
  }
  if (!codex) {
    expect(await agent.evaluate(() => window.projectFixture.calls.find(entry => entry.action === 'send')))
      .toMatchObject({ attachments: [{ name: 'README.md', path: key + '/README.md' }] });
  }
  if (font === 14) {
    await page.getByRole('button', { name: '文件浏览', exact: true }).first().click();
    await page.getByRole('treeitem', { name: 'notes.txt', exact: true }).click();
    const file = page.getByRole('textbox', { name: '文件内容', exact: true });
    await expect(file).toContainText('Windows project notes');
    await file.fill('Saved on Windows');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('已保存', { exact: true }).first()).toBeVisible();
    await capture('saved');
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
  await expect(page.locator('.xterm-rows')).toContainText('Windows PowerShell');
  await capture('terminal');
  const machine = await agent.evaluate(() => window.projectFixture.operations);
  expect(machine.some(op =>
    ['guiTerminalOpen', 'projectDirectories', 'projectFiles', 'projectFileWrite']
      .includes(String(op.operation)))).toBe(false);
  await page.goto('about:blank');
  await agent.close(); await target.close();
}
