import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { draftText, localBackend, nativeShell } from './cli-gui-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const evidence = resolve('../../.codex-tmp/agent-hub-send-focus');
const transparent = 'rgba(0, 0, 0, 0)';

function capture(page: Page, name: string) {
  return page.screenshot({ path: resolve(evidence, name + '.png'), animations: 'disabled', caret: 'initial',
    style: 'textarea, [contenteditable] { caret-animation: manual; }' });
}

async function openComposer(page: Page, mode: string, narrow = false) {
  await page.setViewportSize({ width: narrow ? 960 : 1440, height: 900 });
  if (mode !== 'web') await nativeShell(page);
  await localBackend(page);
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&native&hub${narrow ? '&dark&large' : ''}`);
  const input = page.getByRole('textbox', { name: /^(聊天)?消息$/ });
  const send = page.getByRole('button', { name: '发送消息', exact: true });
  await input.fill('请检查这次修改。');
  await expect(send).toBeEnabled();
  return { input, send };
}

for (const mode of ['local', 'remote', 'web']) {
  for (const narrow of [false, true]) {
    const variant = narrow ? 'dark-large-narrow' : 'light-default';
    test(`${mode}: type again after Enter and click sends (${variant})`, async ({ page }) => {
      const { input, send } = await openComposer(page, mode, narrow);
      await expect(send).toHaveCSS('caret-color', transparent);
      const methods = narrow ? ['click', 'enter'] : ['enter', 'click'];
      for (const [index, method] of methods.entries()) {
        if (method === 'enter') await page.keyboard.press('Enter');
        else await send.click();
        await expect(page.getByText('Codex 已完成检查。', { exact: true })).toHaveCount(index + 1);
        await expect(input).toBeEditable();
        await expect(input).toBeFocused();
        await expect(input).not.toHaveCSS('caret-color', transparent);
        await expect.poll(() => draftText(input)).toBe('');
        // Locator.fill() or locator.press() would focus the editor and mask a regression.
        const next = index === 0 ? '也请检查相关测试。' : '还有哪些需要注意的地方？';
        await page.keyboard.insertText(next);
        await expect.poll(() => draftText(input)).toBe(next);
        await expect(send).toBeEnabled();
        await capture(page, `${mode}-${variant}-${method}`);
      }
    });
  }
}

test('local: finishing a slow send respects focus moved to a different control', async ({ page }) => {
  const { input } = await openComposer(page, 'local');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'codex_gui_request' && args.request.operation === 'send') await pending;
    await route.fallback();
  });
  await page.keyboard.press('Enter');
  const other = page.getByRole('button', { name: 'Agent Hub', exact: true });
  try {
    await expect(input).toHaveAttribute('contenteditable', 'false');
    await expect(input).toBeFocused();
    await other.focus();
  } finally { release(); }
  await expect(page.getByText('Codex 已完成检查。')).toBeVisible();
  await expect(input).toBeEditable();
  await expect(other).toBeFocused();
});

test('local: a rejected send leaves the draft focused for corrections', async ({ page }) => {
  const { input, send } = await openComposer(page, 'local');
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'codex_gui_request' && args.request.operation === 'send') {
      await route.fulfill({ json: { ok: false, error: 'client.cliGui.connectionFailed' } });
    } else await route.fallback();
  });
  await send.click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(send).toBeEnabled();
  await expect(input).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.insertText('先看输入框。');
  await expect.poll(() => draftText(input)).toBe('请检查这次修改。先看输入框。');
  await capture(page, 'local-light-default-rejected');
});
