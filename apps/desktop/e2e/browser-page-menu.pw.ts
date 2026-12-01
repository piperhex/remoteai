import { expect, test } from '@playwright/test';
import { longPress } from './project-browser-touch';

for (const mode of ['local', 'remote', 'web']) for (const dark of [false, true]) {
  test(`${mode} preview menu: ${dark ? 'dark narrow 20px' : 'light wide 14px'}`, async ({ page }, info) => {
    await page.setViewportSize({ width: dark ? 850 : 1440, height: 900 });
    await page.goto(`e2e/browser-page-menu-harness.html?mode=${mode}${dark ? '&dark' : ''}`);
    await page.getByRole('button', { name: '打开网页', exact: true }).click();
    const preview = page.locator('.website-browser-stream');
    await expect(preview).toBeVisible();
    await preview.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: '标签页操作' });
    await expect(menu.getByRole('menuitem')).toHaveText(['标注并引用', '复制图片', '下载图片']);
    await menu.getByRole('menuitem', { name: '标注并引用', exact: true }).hover();
    await page.screenshot({ path: info.outputPath(`${mode}-${dark ? 'dark-20px' : 'light-14px'}-menu.png`) });
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await longPress(page, preview, '标签页操作');
    await menu.getByRole('menuitem', { name: '标注并引用', exact: true }).click();
    const editor = page.frameLocator('iframe[title="图片标注"]');
    await expect(editor.getByRole('button', { name: '完成', exact: true })).toBeEnabled();
    const box = (await editor.locator('canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width * .3, box.y + box.height * .3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .6, box.y + box.height * .5, { steps: 8 });
    await page.mouse.up();
    await page.screenshot({ path: info.outputPath(`${mode}-${dark ? 'dark-20px' : 'light-14px'}-editor.png`) });
    await editor.getByRole('button', { name: '完成', exact: true }).click();
    await expect(page.locator('[aria-label="图片附件"] img')).toHaveCount(1);
    await expect(page.getByRole('textbox', { name: '消息', exact: true })).toHaveValue('请查看标注的位置');
    await expect(page.getByTestId('references')).toHaveText('1');
    await page.screenshot({ path: info.outputPath(`${mode}-${dark ? 'dark-20px' : 'light-14px'}-draft.png`) });
    await page.getByRole('button', { name: '切换引用可用状态', exact: true }).click();
    await preview.click({ button: 'right' });
    await expect(menu.getByRole('menuitem', { name: '标注并引用', exact: true })).toHaveAttribute('aria-disabled', 'true');
    const download = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: '下载图片', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('image.png');
    await page.getByRole('button', { name: '切换引用可用状态', exact: true }).click();
    await preview.click({ button: 'right' });
    // Switching a draft while a menu is open must not send that menu's request into the new draft.
    await page.getByRole('button', { name: '切换草稿', exact: true }).evaluate(button => button.click());
    await expect(page.getByTestId('scope')).toHaveText('draft-b');
    await menu.getByRole('menuitem', { name: '标注并引用', exact: true }).click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('iframe[title="图片标注"]')).toHaveCount(0);
    await expect(page.locator('[aria-label="图片附件"] img')).toHaveCount(0);
  });
}
