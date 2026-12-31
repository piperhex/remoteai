import { readFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { localBackend, nativeShell } from './cli-gui-support';
import { mainSideChatThread, resetSideChatFixture, sideChatFixture } from './workspace-side-chat-fixture';

const icon = 'src-tauri/icons/128x128.png';
export const draft = '评审结束后再整理建议。';
type Scenario = {
  mode: string; large?: boolean; dark?: boolean; legacy?: boolean; legacyAccess?: boolean;
  extended?: boolean; native?: boolean; maximum?: boolean;
};

async function windowsImages(page: Page) {
  await nativeShell(page);
  const file = { name: 'side.png', mimeType: 'image/png', data: readFileSync(icon, 'base64') };
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'codex_gui_remote_clipboard_images') {
      return route.fulfill({ json: { ok: true, result: [file] } });
    }
    if (command === 'codex_gui_dropped_files') {
      expect(args.request).toMatchObject({ mode: 'remote', paths: ['C:/fixture/side.png'] });
      return route.fulfill({ json: { ok: true, result: { files: [file], references: [] } } });
    }
    await route.fallback();
  });
}

export async function openThread(page: Page, options: Scenario) {
  const { mode, large, dark = large, legacy, legacyAccess, extended, native, maximum } = options;
  resetSideChatFixture();
  const phone = mode === 'phone';
  page.setDefaultTimeout(15_000);
  test.setTimeout(210_000);
  page.setDefaultNavigationTimeout(150_000);
  const mobile = maximum ? { width: 320, height: 568 } : { width: large ? 360 : 390, height: large ? 800 : 844 };
  await page.setViewportSize(phone ? mobile
    : { width: large ? 1080 : 1520, height: 940 });
  await localBackend(page, true, { threads: [mainSideChatThread], sideChat: sideChatFixture });
  if (native) await windowsImages(page);
  await page.goto('/e2e/cli-gui-harness.html?sideChat&mode=' + (phone ? 'web' : mode)
    + (native ? '&native' : '') + (maximum ? '&maximum' : '')
    + (large ? '&large' : '') + (dark ? '&dark' : '') + (legacy ? '&legacySide' : '')
    + (legacyAccess ? '&legacyAccess' : '') + (extended ? '&sideCatalog' : ''));
  const open = page.getByRole('button', { name: /^(展开对话列表|打开聊天列表)$/ });
  if (phone || await open.isVisible()) await open.click();
  const running = page.locator('[data-running-conversations] button[aria-expanded="true"]');
  if (await running.isVisible()) await running.click();
  await page.getByRole('button', { name: mainSideChatThread.name!, exact: true }).last().click();
  await expect(page.getByText('我会先在独立的工作树里查看改动', { exact: false })).toBeVisible();
  if (await running.isVisible()) await running.click();
  const main = page.getByRole('textbox', { name: /^(聊天)?消息$/ });
  await main.fill(draft);
  return main;
}

export function controls(page: Page, info: TestInfo, { mode, large, dark = large, extended, maximum }: Scenario) {
  const font = maximum ? '-font24' : large ? '-font20' : '-font14';
  const name = mode + (dark ? '-dark' : '-light') + font + (extended ? '-many' : '');
  const phone = mode === 'phone';
  const capture = (state: string) => page.screenshot({ path: info.outputPath(name + '-' + state + '.png'),
    caret: 'initial', animations: 'disabled' });
  const panel = page.getByRole('region', { name: '侧边聊天', exact: true });
  const button = (label: string) => panel.getByRole('button', { name: label, exact: true });
  const open = async (first = false) => {
    if (phone) {
      await page.getByRole('button', { name: testText('client.git.openTools'), exact: true }).tap();
      const firstTool = page.locator('.chat-tools-menu button:visible').first();
      await expect(firstTool).toHaveText('侧边聊天');
      if (first) {
        await firstTool.tap({ trial: true });
        await expect(page.locator('.ant-popover:visible').filter({ has: firstTool })).toHaveCSS('opacity', '1');
        await capture('tools');
      }
      await firstTool.tap();
    } else await page.keyboard.press('Control+Alt+s');
    await expect(panel).toBeVisible();
    if (phone) {
      await expect.poll(() => panel.evaluate(node => Math.round(node.getBoundingClientRect().bottom - innerHeight)))
        .toBe(0);
    }
  };
  const close = async () => {
    if (phone) await panel.getByRole('button', { name: /^关闭/ }).tap();
    else await page.getByRole('button', { name: '关闭详情抽屉' }).click();
    await expect(panel).toBeHidden();
  };
  const model = panel.getByRole('button', { name: phone ? /，聊天设置$/ : /^模型与推理强度/ });
  return { open, close, panel, button, capture, model, input: panel.getByRole('textbox'),
    photo: panel.getByRole('img', { name: '待发送图片 1' }) };
}
export type Controls = ReturnType<typeof controls>;
