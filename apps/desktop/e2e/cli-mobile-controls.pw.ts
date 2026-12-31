import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { localBackend } from './cli-gui-support';

test.use({ viewport: { width: 393, height: 873 }, hasTouch: true, isMobile: true,
  actionTimeout: 15_000, screenshot: 'only-on-failure' });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const settings = (page: Page) => page.getByRole('button', { name: /聊天设置/ });
const capture = (page: Page, name: string) => page.screenshot({ animations: 'disabled', caret: 'initial',
  path: resolve('../../.codex-tmp/claude-conversation-controls', 'mobile-' + name + '.png') });

async function createProject(page: Page, name: string) {
  await button(page, '选择项目').click();
  await button(page, '新建项目').click();
  await button(page, 'D:/').click();
  await button(page, 'jiutian-projects').click();
  await button(page, '新建文件夹').click();
  await page.getByRole('textbox', { name: '名称' }).fill(name);
  await button(page, '确定').click();
  await expect(page.locator('.mobile-project-current')).toContainText('D:/jiutian-projects/' + name);
  await button(page, '使用此文件夹').click();
  await expect(button(page, '选择项目')).toContainText(name);
}

async function send(page: Page, text: string) {
  await page.locator('.cli-gui-codex-content textarea').fill(text);
  await button(page, '发送消息').click();
  await button(page, '允许这一次').click();
  await expect(button(page, '允许这一次')).toHaveCount(0);
  await expect(page.getByText(text, { exact: true })).toBeVisible();
}

async function updateClaude(page: Page, label: string) {
  await send(page, '请总结最近的改动。');
  await settings(page).click();
  const mode = page.getByRole('radio', { name: '自动批准文件编辑', exact: true });
  await mode.click();
  await expect(mode).toHaveAttribute('aria-checked', 'true');
  await capture(page, label + '-access');
  await page.locator('.adm-mask:visible').last().click({ position: { x: 15, y: 8 } });
  const edit = button(page, '编辑消息');
  await expect(edit).toHaveCount(1);
  await edit.click();
  const editor = page.getByRole('textbox', { name: '编辑消息内容' });
  await expect(editor).toHaveValue('请总结最近的改动。');
  await editor.fill('请总结改动并列出测试。');
  await capture(page, label + '-edit');
  await button(page, '发送').click();
  await button(page, '允许这一次').click();
  await expect(page.getByText('请检查项目。', { exact: true })).toHaveCount(1);
  await expect(page.getByText('请总结最近的改动。', { exact: true })).toHaveCount(0);
  await expect(page.getByText('请总结改动并列出测试。', { exact: true })).toHaveCount(1);
  await capture(page, label + '-updated');
}

for (const large of [false, true]) {
  for (const engine of ['Codex', 'Claude', 'Gemini']) {
    const label = engine + (large ? '-dark' : '-light');
    test('mobile Web ' + label + ' project and conversation controls', async ({ page }) => {
      await localBackend(page);
      await page.goto('/e2e/cli-gui-harness.html?mode=web&swipe' + (large ? '&dark&large' : ''));
      if (engine !== 'Codex') {
        await settings(page).click();
        await button(page, '选择 CLI').click();
        await page.getByRole('radio', { name: engine + ' GUI', exact: true }).click();
      }
      const name = engine + 'Project';
      await createProject(page, name);
      if (engine === 'Codex') {
        await page.locator('.cli-gui-codex-content textarea').fill('请检查项目。');
        await button(page, '发送消息').click();
        await expect(page.getByText('请检查项目。', { exact: true })).toBeVisible();
      } else await send(page, '请检查项目。');
      if (engine === 'Claude') await updateClaude(page, label);
      await button(page, '打开聊天列表').click();
      await button(page, '新聊天').click();
      await button(page, '选择项目').click();
      const option = page.locator('.chat-project-option').filter({ hasText: name });
      await expect(option).toHaveCount(1);
      await expect(option).toContainText('D:/jiutian-projects/' + name);
      await capture(page, label + '-projects');
      await option.click();
      await expect(button(page, '选择项目')).toContainText(name);
    });
  }
}
