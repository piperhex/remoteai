import { test, expect } from '@playwright/test';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { draftText, localBackend } from './cli-gui-support';
import { mainSideChatThread, resetSideChatFixture, sideChatFixture } from './workspace-side-chat-fixture';

for (const mode of ['local', 'remote', 'web']) {
  for (const large of [false, true]) {
    const name = mode + (large ? '-dark-font20' : '-light-font14');
    test(name + ' asks a side question during an active Codex turn', async ({ page }, info) => {
      resetSideChatFixture();
      page.setDefaultTimeout(12_000);
      page.setDefaultNavigationTimeout(90_000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setViewportSize({ width: large ? 1080 : 1520, height: 940 });
      await localBackend(page, true, { threads: [mainSideChatThread], sideChat: sideChatFixture });
      await page.goto('/e2e/cli-gui-harness.html?sideChat&mode=' + mode + (large ? '&large&dark' : ''));
      const button = (label: string) => page.getByRole('button', { name: label, exact: true });
      const screenshot = (state: string) => page.screenshot({ path: info.outputPath(name + '-' + state + '.png'),
        animations: 'disabled' });
      const open = button('展开对话列表');
      if (await open.isVisible()) await open.click();
      const running = page.locator('[data-running-conversations] button[aria-expanded="true"]');
      if (await running.isVisible()) await running.click();
      await button(mainSideChatThread.name!).last().click();
      const original = page.getByText('我会先在独立的工作树里查看改动', { exact: false });
      await expect(original).toBeVisible();
      if (await running.isVisible()) await running.click();
      const main = page.getByRole('textbox', { name: /^(聊天)?消息$/ });
      const draft = '评审结束后再整理建议。';
      await main.fill(draft);
      await button('侧栏内容').click();
      const drawer = page.locator('aside[data-details-panel]');
      await expect(drawer.getByRole('navigation').getByRole('button', { name: '侧边聊天' })).toBeVisible();
      await screenshot('start');
      await button('＋ 新增').click();
      const menu = page.getByRole('menuitem', { name: '侧边聊天', exact: true });
      await expect(menu).toBeVisible();
      await expect(page.locator('.workspace-drawer-add-menu:visible')).toHaveCSS('opacity', '1');
      await screenshot('plus');
      await menu.click();
      const input = drawer.getByRole('textbox');
      await expect(input).toBeFocused();
      await expect(drawer.getByRole('status')).toHaveCount(0);
      await screenshot('empty');
      await input.fill('你刚说的工作树是什么？');
      await input.press('Enter');
      await expect(drawer).toContainText('另一份工作目录');
      await input.fill('能列出它们吗？');
      await button('发送问题').click();
      await expect(drawer.locator('code')).toHaveText('git worktree list');
      await expect(drawer.getByRole('article')).toHaveCount(2);
      await expect(original).toBeVisible();
      await expect.poll(() => draftText(main)).toBe(draft);
      await screenshot('answer');
      await button('侧边聊天记录').click();
      await expect(drawer.getByRole('navigation')).toContainText('你刚说的工作树是什么？');
      await expect(drawer.getByRole('navigation').getByRole('button')).toHaveCount(1);
      await screenshot('history');
      await button('关闭详情抽屉').click();
      await expect(page.getByText('你刚说的工作树是什么？').first()).toBeHidden();
      await expect.poll(() => draftText(main)).toBe(draft);
      await button(mode === 'local' ? '添加' : '添加内容').click();
      await expect(menu).toBeVisible();
      await screenshot('composer');
      await menu.click();
      await expect(input).toBeFocused();
      await expect(drawer.getByRole('article')).toHaveCount(2);
      await expect.poll(() => draftText(main)).toBe(draft);
      await input.fill('保留这条追问');
      await page.context().setOffline(true);
      try {
        for (const language of ['en', 'ja', 'ru', 'unknown', 'zh']) {
          await page.evaluate(value => (window as Window & { setCliLanguage: (lang: string) => void })
            .setCliLanguage(value), language);
          // Invalid preferences leave the last supported language in use.
          const current = language === 'unknown' ? 'ru' : language;
          await expect(input).toHaveAttribute('placeholder', testText('client.sideChat.placeholder', {}, current));
          await expect(drawer.getByRole('tab', { selected: true }))
            .toHaveText(testText('client.sideChat.title', {}, current));
          await expect(input).toHaveValue('保留这条追问');
        }
      } finally {
        await page.context().setOffline(false);
      }
      await expect.poll(() => draftText(main)).toBe(draft);
      expect(errors).toEqual([]);
    });
  }
}
