import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { chooseFixtureProject, localBackend, nativeShell, openProjectMenu, projectPicker } from './cli-gui-support';

test.use({ actionTimeout: 15_000, launchOptions: testBrowserLaunchOptions({
  args: ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'],
}) });

const screens = resolve('../../.codex-tmp/claude-conversation-controls');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const access = (page: Page) => page.locator('.cli-gui-codex-content button[aria-haspopup=menu]')
  .filter({ has: page.locator('svg.lucide-shield-check') });
const capture = (page: Page, name: string) =>
  page.screenshot({ path: resolve(screens, name + '.png'), animations: 'disabled', caret: 'initial' });

async function open(page: Page, mode: string, engine: string, large = false) {
  await page.setViewportSize({ width: large ? 980 : 1320, height: 930 });
  if (mode === 'local') await nativeShell(page);
  const fixture = await localBackend(page);
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&native${large ? '&large&dark' : ''}`,
    { waitUntil: 'domcontentloaded', timeout: 180_000 });
  const selector = page.locator('.cli-gui-engine:visible');
  await expect(selector).toContainText('Codex GUI', { timeout: 60_000 });
  if (engine !== 'Codex') await chooseEngine(page, engine);
  return fixture;
}

async function chooseEngine(page: Page, engine: string) {
  const selector = page.locator('.cli-gui-engine:visible');
  if ((await selector.innerText()).includes(engine + ' GUI')) return;
  await selector.click();
  await page.getByRole('menuitem', { name: engine + ' GUI', exact: true }).click();
  await expect(selector).toContainText(engine + ' GUI');
}

async function freshChat(page: Page) {
  const expand = page.getByRole('button', { name: /^(展开对话列表|打开聊天列表)$/ });
  if (await expand.isVisible()) await expand.click();
  await button(page, '新对话').click();
}

async function reconnect(page: Page, mode: string) {
  if (mode === 'local') return;
  await page.evaluate(() => (window as unknown as { reconnectGui(): void }).reconnectGui());
  await expect(page.locator('.chat-page')).toContainText(/中继|Relay/);
}

async function send(page: Page, engine: string, text: string, pending = false) {
  const pane = page.locator('.cli-gui-codex-content');
  await pane.getByRole('textbox', { name: /^(聊天)?消息$/ }).fill(text);
  await button(page, '发送消息').click();
  if (engine !== 'Codex' && !pending) {
    const approve = button(page, '允许这一次');
    await approve.click();
    await expect(approve).toBeHidden();
  }
  await expect(pane).toContainText(text);
}

async function createFolder(page: Page, name: string) {
  await openProjectMenu(page);
  await button(page, '新建项目').click();
  await page.locator('.pe-entry[data-path="D:/"]').dblclick();
  await page.locator('.pe-entry[data-path="D:/jiutian-projects"]').dblclick();
  await expect(page.locator('.pe-footer input')).toHaveValue('D:/jiutian-projects');
  await button(page, '新建').click();
  await page.getByRole('menuitem', { name: '文件夹', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('textbox').fill(name);
  await dialog.locator('button[type=submit]').click();
  const entry = page.locator(`.pe-entry[data-path="D:/jiutian-projects/${name}"]`);
  await expect(entry).toBeVisible();
  await expect(entry).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.pe-footer input')).toHaveValue('D:/jiutian-projects/' + name);
  await button(page, '选择文件夹').click();
  await expect(projectPicker(page)).toHaveText(name);
}

for (const mode of ['local', 'remote', 'web']) {
  for (const engine of ['Codex', 'Claude', 'Gemini']) {
    test(`${mode} ${engine} remembers a newly created folder in a fresh chat`, async ({ page }) => {
      const name = '新项目-' + engine;
      await open(page, mode, engine);
      await createFolder(page, name);
      await send(page, engine, '请查看新项目的目录。');
      await expect(projectPicker(page)).toHaveText(name);
      await freshChat(page);
      // A selected folder is always prepended to the picker. Verify the directory independently of that fallback.
      await chooseFixtureProject(page);
      await expect(projectPicker(page)).toHaveAttribute('title', 'F:/projects/remoteai');
      await openProjectMenu(page);
      const option = page.getByRole('menuitemradio', { name, exact: true });
      await expect(option).toHaveCount(1);
      await expect(option).toHaveAttribute('title', 'D:/jiutian-projects/' + name);
      if (mode !== 'local') {
        await page.keyboard.press('Escape');
        await expect(option).toBeHidden();
        await reconnect(page, mode);
        await openProjectMenu(page);
        await expect(option).toHaveCount(1);
        await expect(option).toHaveAttribute('title', 'D:/jiutian-projects/' + name);
      }
      await option.hover();
      await capture(page, `${mode}-${engine}-projects`);
      await option.click();
      await expect(projectPicker(page)).toHaveText(name);
    });
  }
  test(`${mode} switches CLI without losing a new project in a narrow dark window`, async ({ page }) => {
    const name = '共用项目';
    await open(page, mode, 'Claude', true);
    await createFolder(page, name);
    await send(page, 'Claude', '检查项目。');
    await freshChat(page);
    await reconnect(page, mode);
    for (const engine of ['Codex', 'Gemini']) {
      await chooseEngine(page, engine);
      await openProjectMenu(page);
      const option = page.getByRole('menuitemradio', { name, exact: true });
      await expect(option).toHaveCount(1);
      await expect(option).toHaveAttribute('title', 'D:/jiutian-projects/' + name);
      await option.hover();
      await capture(page, `${mode}-dark-${engine}-shared`);
      await option.click();
      await expect(projectPicker(page)).toHaveText(name);
      await send(page, engine, '继续查看项目。');
      await expect(projectPicker(page)).toHaveText(name);
      if (engine === 'Codex') await freshChat(page);
    }
  });
  test(`${mode} Claude changes approval and replaces a prompt while generating`, async ({ page }) => {
    const fixture = await open(page, mode, 'Claude', true);
    const messages = [
      { id: '1', first: 1, last: 1, role: 'user' as const, text: '请检查整个项目。', messageId: 'in-progress' },
      { id: '2', first: 2, last: 2, role: 'assistant' as const, text: '正在检查项目。' },
    ];
    if (mode === 'local') fixture.setHistory('claude', messages, 'running');
    else await page.evaluate(items => (Reflect.get(window, 'cliFixture') as typeof fixture)
      .setHistory('claude', items, 'running'), messages);
    const expand = page.getByRole('button', { name: /^(展开对话列表|打开聊天列表)$/ });
    if (await expand.isVisible()) await expand.click();
    await page.locator('[data-cli-thread="claude-history"] button').click();
    const pane = page.locator('.cli-gui-codex-content:visible');
    await expect(pane).toContainText('正在检查项目。');
    const running = page.locator('[data-running-conversations] button[aria-expanded="true"]');
    if (await running.isVisible()) await running.click();
    await access(page).click();
    const choice = page.getByRole('menuitemradio', { name: '自动批准文件编辑', exact: true });
    await choice.hover();
    await capture(page, mode + '-dark-live-access');
    await choice.click();
    await expect(access(page)).toContainText('自动批准文件编辑');
    await pane.getByText('请检查整个项目。', { exact: true }).hover();
    await button(page, '编辑消息').click();
    const input = page.getByRole('textbox', { name: '编辑消息内容', exact: true });
    await input.fill('请只检查最近修改的文件。');
    await capture(page, mode + '-dark-live-edit');
    await button(page, '发送').click();
    await expect(input).toHaveCount(0);
    await expect(pane).not.toContainText('请检查整个项目。');
    await expect(pane).toContainText('请只检查最近修改的文件。');
    await expect(pane).not.toContainText('正在检查项目。');
    await expect(access(page)).toContainText('自动批准文件编辑');
    await expect(button(page, '允许这一次')).toBeEnabled();
  });

  test(`${mode} Claude edits the last message and changes approval mode after sending`, async ({ page }) => {
    await open(page, mode, 'Claude');
    await send(page, 'Claude', '请查看项目结构。');
    await send(page, 'Claude', '请总结最近的改动。', true);
    const pending = button(page, '允许这一次');
    await expect(pending).toBeEnabled();
    await expect(access(page)).toBeEnabled();
    await access(page).click();
    const option = page.getByRole('menuitemradio', { name: '自动批准文件编辑', exact: true });
    await option.hover();
    await capture(page, mode + '-claude-access');
    await option.click();
    await expect(access(page)).toContainText('自动批准文件编辑');
    await expect(pending).toBeEnabled();
    await pending.click();
    await expect(pending).toBeHidden();
    await page.getByText('请总结最近的改动。', { exact: true }).hover();
    const edit = button(page, '编辑消息');
    await expect(edit).toHaveCount(1);
    await expect(edit).toBeEnabled();
    await edit.click();
    const input = page.getByRole('textbox', { name: '编辑消息内容', exact: true });
    await input.fill('请总结最近的改动，并列出需要补充的测试。');
    await expect(button(page, '删除消息')).toHaveCount(0);
    await capture(page, mode + '-claude-edit');
    await button(page, '发送').click();
    await button(page, '允许这一次').click();
    await expect(input).toHaveCount(0);
    await expect(page.getByText('请查看项目结构。', { exact: true })).toHaveCount(1);
    await expect(page.getByText('请总结最近的改动。', { exact: true })).toHaveCount(0);
    await expect(page.getByText('请总结最近的改动，并列出需要补充的测试。', { exact: true })).toHaveCount(1);
    await freshChat(page);
    await reconnect(page, mode);
    await page.locator('[data-cli-thread^="created-"]').click();
    await expect(access(page)).toContainText('自动批准文件编辑');
    await expect(page.getByText('请总结最近的改动，并列出需要补充的测试。', { exact: true })).toBeVisible();
    await capture(page, mode + '-claude-reopened');
  });
}
