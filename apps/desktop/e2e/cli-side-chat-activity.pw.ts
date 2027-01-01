import { expect, test, type Locator } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { activityQuestion, runningQuestion } from './workspace-side-chat-fixture';
import { draftText } from './cli-gui-support';
import { controls, draft, openThread, type Controls } from './side-chat-support';
import { expectChatScrollbar, swipeList } from './side-chat-picker';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

const outputArea = (panel: Locator) =>
  panel.locator('.cs-command-output, .chat-virtual-command:not(.is-command) .chat-virtual-command-viewport');

async function expectReadableOutput(output: Locator) {
  const contrast = await output.locator('pre').last().evaluate(node => {
    const context = document.createElement('canvas').getContext('2d')!;
    const paint = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    };
    const luminance = () => {
      const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, value => value / 255)
        .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const layers: string[] = [];
    for (let el: Element | null = node; el; el = el.parentElement) layers.push(getComputedStyle(el).backgroundColor);
    paint('white');
    layers.reverse().forEach(paint);
    const background = luminance();
    paint(getComputedStyle(node).color);
    const text = luminance();
    return (Math.max(background, text) + .05) / (Math.min(background, text) + .05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
}

async function inspectCompleted({ panel, button, input, capture }: Controls) {
  const process = panel.getByRole('button', { name: /^查看处理过程，4 项活动/ });
  const command = panel.getByRole('button', { name: /运行失败.*git status --short/ });
  await input.fill(activityQuestion);
  await expect(input).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await capture('draft');
  await button('发送问题').click();
  await expect(process).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByText('ok', { exact: true })).toHaveCount(1);
  await expect(command).toBeHidden();
  await expect(process).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await capture('completed');
  await process.click();
  await expect(panel.getByRole('button', { name: /运行失败.*git/ })).toHaveCount(2);
  await expect(panel).not.toContainText('CreateRestrictedToken');
  await capture('process');
  await command.click();
  await expect(panel).toContainText('CreateRestrictedToken failed: 87');
  await expect(panel).toContainText('退出码：-1');
  await panel.getByText('退出码：-1').scrollIntoViewIfNeeded();
  await expect(panel.getByRole('button', { name: '复制命令' })).toBeVisible();
  await expect(panel.getByRole('button', { name: '复制输出' })).toBeVisible();
  const output = outputArea(panel);
  await expectReadableOutput(output);
  await expectChatScrollbar(panel.getByRole('log'));
  expect(await output.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  expect(await panel.getByRole('log').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await capture('failed');
  await button('复制命令').click();
  await expect(panel).toHaveAttribute('data-copied', 'pwsh -NoProfile -Command "git status --short --branch"');
  await button('复制输出').click();
  await expect(panel).toHaveAttribute('data-copied', 'CreateRestrictedToken failed: 87');
  await command.click();
  await panel.getByRole('button', { name: /list_mcp_resources/ }).click();
  await expect(panel).toContainText('README.md');
  await capture('tool');
  await button('侧边聊天记录').click();
  await panel.getByRole('navigation').getByRole('button', { name: /测试 你回复ok/ }).click();
  await expect(process).toHaveAttribute('aria-expanded', 'false');
  await process.click();
  await command.click();
  await expect(panel).toContainText('退出码：-1');
  await panel.getByText('退出码：-1').scrollIntoViewIfNeeded();
  await capture('history');
}

async function inspectLongOutput({ panel, capture }: Controls, phone: boolean) {
  await panel.getByRole('button', { name: /运行失败.*git status --short/ }).click();
  const retry = panel.getByRole('button', { name: /运行失败.*git --no-optional-locks/ });
  await retry.click();
  const output = outputArea(panel);
  await expect(output).toContainText('trace 1');
  await expectChatScrollbar(output);
  await output.scrollIntoViewIfNeeded();
  const distance = () => output.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
  expect(await distance()).toBeGreaterThan(0);
  if (phone) {
    await swipeList(panel.page(), output);
    if (await distance() > 1) await swipeList(panel.page(), output);
  } else {
    await output.hover();
    await panel.page().mouse.wheel(0, 3000);
  }
  await expect.poll(distance).toBeLessThanOrEqual(1);
  await expect(output).toContainText('trace 60');
  await capture('last');
  await retry.click();
}

async function inspectRunning({ panel, button, input, capture }: Controls) {
  await button('新建侧边聊天').click();
  await input.fill(runningQuestion);
  await button('发送问题').click();
  const process = panel.getByRole('button', { name: /^查看处理过程，2 项活动/ });
  await expect(process).toHaveAttribute('aria-expanded', 'true');
  const command = panel.getByRole('button', { name: /正在运行.*git status/ });
  await command.click();
  await expect(panel).toContainText('Checking files…');
  await expect(panel).not.toContainText('CreateRestrictedToken');
  await capture('running');
  await process.click();
  await expect(command).toBeHidden();
}

for (const mode of ['local', 'remote', 'web', 'phone']) {
  test.describe(mode + ' side process', () => {
    const phone = mode === 'phone';
    test.use({ hasTouch: phone, isMobile: phone });
    for (const large of [false, true]) for (const dark of [false, true]) {
      test(`${dark ? 'dark' : 'light'} ${large ? 'enlarged' : 'default'}`, async ({ page }, info) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const scenario = { mode, large, dark };
        const main = await openThread(page, scenario);
        const ui = controls(page, info, scenario);
        await ui.open();
        await ui.panel.evaluate(panel => {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true, value: { writeText: async (text: string) => { panel.dataset.copied = text; } },
          });
        });
        await inspectCompleted(ui);
        await inspectLongOutput(ui, phone);
        await inspectRunning(ui);
        await ui.close();
        await expect.poll(() => draftText(main)).toBe(draft);
        expect(errors).toEqual([]);
      });
    }
  });
}
