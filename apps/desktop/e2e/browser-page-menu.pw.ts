import { expect, test } from '@playwright/test';
import { longPress } from './project-browser-touch';

test('remote preview searches the captured selection with the configured custom engine', async ({ page }, info) => {
  const query = 'example.com/?q=交付时间 & 状态\n需要包含整段选中的内容，即使菜单只展示前面一小段';
  await page.addInitScript(() => localStorage.setItem('remoteai:browser-search-engine', JSON.stringify({
    selected: 'custom-library', custom: [{ id: 'custom-library', name: '资料库', template: location.origin + '/search?q=%s' }],
  })));
  await page.route('**/search?q=*', route => route.fulfill({ contentType: 'text/html', body: '<title>资料库搜索</title>' }));
  await page.goto('e2e/browser-page-menu-harness.html?mode=remote&selection=' + encodeURIComponent(query));
  await page.getByRole('button', { name: '打开网页', exact: true }).click();
  await page.getByRole('button', { name: '切换引用可用状态' }).click();
  await longPress(page, page.locator('.website-browser-stream'), '标签页操作');
  const search = page.getByRole('menuitem', { name: /^用资料库搜索/ });
  await expect(search).toHaveText('用资料库搜索“' + Array.from(query.replace('\n', ' ')).slice(0, 32).join('') + '…”');
  await page.screenshot({ path: info.outputPath('remote-preview-search.png') });
  await search.click();
  await expect(page.locator('.browser-tab-selected iframe[data-browser-frame]'))
    .toHaveAttribute('data-browser-frame', new URL('/search?q=' + encodeURIComponent(query), page.url()).href);
  await expect(page.getByRole('tab', { name: '项目交付' })).toHaveCount(1);
});

for (const mode of ['local', 'remote', 'web']) for (const dark of [false, true]) {
  test(`${mode} preview menu: ${dark ? 'dark narrow 20px' : 'light wide 14px'}`, async ({ page }, info) => {
    await page.setViewportSize({ width: dark ? 850 : 1440, height: 900 });
    await page.goto(`e2e/browser-page-menu-harness.html?mode=${mode}${dark ? '&dark' : ''}`);
    await page.getByRole('button', { name: '打开网页', exact: true }).click();
    const preview = page.locator('.website-browser-stream');
    await expect(preview).toBeVisible();
    await preview.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: '标签页操作' });
    await expect(menu.getByRole('menuitem')).toHaveText(['引用网页', '截图并标注', '复制图片', '下载图片']);
    await menu.getByRole('menuitem', { name: '截图并标注', exact: true }).hover();
    await page.screenshot({ path: info.outputPath(`${mode}-${dark ? 'dark-20px' : 'light-14px'}-menu.png`) });
    await menu.getByRole('menuitem', { name: '引用网页', exact: true }).click();
    await expect(page.getByTestId('page-quote')).toHaveAttribute('data-tab-id', /.+/);
    await expect(page.locator('iframe[title="图片标注"]')).toHaveCount(0);
    await expect(menu).toBeHidden();
    await page.getByRole('tab', { name: '项目交付' }).click({ button: 'right' });
    const tabMenu = page.getByRole('menu', { name: '标签页操作' });
    await expect(tabMenu.getByRole('menuitem').nth(-2)).toHaveText('引用网页');
    await tabMenu.getByRole('menuitem', { name: '引用网页', exact: true }).hover();
    await page.screenshot({ path: info.outputPath('tab-reference-menu.png'), animations: 'disabled' });
    await tabMenu.getByRole('menuitem', { name: '引用网页', exact: true }).click();
    await expect(page.getByTestId('references')).toHaveText('2');
    await expect(tabMenu).toBeHidden();
    await preview.click({ button: 'right' });
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await longPress(page, preview, '标签页操作');
    await menu.getByRole('menuitem', { name: '截图并标注', exact: true }).click();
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
    await expect(page.getByTestId('references')).toHaveText('3');
    await page.screenshot({ path: info.outputPath(`${mode}-${dark ? 'dark-20px' : 'light-14px'}-draft.png`) });
    await page.getByRole('button', { name: '切换引用可用状态', exact: true }).click();
    await preview.click({ button: 'right' });
    await expect(menu.getByRole('menuitem', { name: '截图并标注', exact: true })).toHaveAttribute('aria-disabled', 'true');
    const download = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: '下载图片', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('image.png');
    await page.getByRole('button', { name: '切换引用可用状态', exact: true }).click();
    await preview.click({ button: 'right' });
    // Switching a draft while a menu is open must not send that menu's request into the new draft.
    await page.getByRole('button', { name: '切换草稿', exact: true }).evaluate(button => button.click());
    await expect(page.getByTestId('scope')).toHaveText('draft-b');
    await menu.getByRole('menuitem', { name: '截图并标注', exact: true }).click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('iframe[title="图片标注"]')).toHaveCount(0);
    await expect(page.locator('[aria-label="图片附件"] img')).toHaveCount(0);
  });
}
