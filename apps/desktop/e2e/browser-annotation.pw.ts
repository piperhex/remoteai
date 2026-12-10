import { expect, test } from '@playwright/test';
import { localCommands, draw, expectDraftText } from './image-annotation-helpers';
import { longPress } from './project-browser-touch';

for (const mode of ['local', 'remote', 'web']) {
  for (const dark of [false, true]) {
    test(`${mode} sidebar: ${dark ? 'dark narrow' : 'light wide'} annotations reach the current draft`,
      async ({ page }, info) => {
        await page.setViewportSize({ width: dark ? 1024 : 1440, height: 900 });
        await page.route('https://fonts.googleapis.com/**', route => route.abort());
        const local = mode === 'local' ? await localCommands(page) : null;
        const harness = local ? 'gui-features-harness' : 'image-preview-annotation-harness';
        await page.goto(`/e2e/${harness}.html?browserAnnotation&mode=${mode}${dark ? '&dark' : ''}`);
        if (local) {
          const expand = page.getByRole('button', { name: '展开对话列表', exact: true });
          if (await expand.isVisible()) await expand.click();
          await page.getByRole('button', { name: '图片标注', exact: true }).click();
        }
        await page.getByRole('textbox', { name: /^(聊天)?消息$/ }).fill('请查看我圈出的内容');
        await page.getByRole('button', { name: '打开侧边网页', exact: true }).click();
        const browser = page.locator('.website-preview-browser');
        await expect(browser.frameLocator('iframe').getByText('交付清单')).toBeVisible();
        const tab = browser.getByRole('tab', { name: '项目交付', exact: true });
        await tab.click({ button: 'right' });
        const menu = page.getByRole('menu', { name: '标签页操作' });
        const annotate = menu.getByRole('menuitem', { name: '截图并标注网页', exact: true });
        await expect(annotate).toBeEnabled();
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await longPress(page, tab, '标签页操作');
        await expect(annotate).toBeEnabled();
        await annotate.hover();
        await page.screenshot({ path: info.outputPath(`${mode}-sidebar-${dark ? 'dark' : 'light'}-menu.png`) });
        await annotate.click();
        const editor = page.frameLocator('iframe[title="图片标注"]');
        await expect(editor.getByRole('button', { name: '完成', exact: true })).toBeEnabled();
        await draw(page);
        await page.screenshot({ path: info.outputPath(`${mode}-sidebar-${dark ? 'dark' : 'light'}-editor.png`) });
        await editor.getByRole('button', { name: '完成', exact: true }).click();
        await expect(page.locator('iframe[title="图片标注"]')).toHaveCount(0);
        await expectDraftText(page);
        await expect(page.locator(local ? '[aria-label="图片附件"] img' : '.chat-attachment-preview img')).toHaveCount(1);
        if (local) expect(local.sent).toHaveLength(0);
        await page.screenshot({ path: info.outputPath(`${mode}-sidebar-${dark ? 'dark' : 'light'}-draft.png`) });
      });
  }
}
