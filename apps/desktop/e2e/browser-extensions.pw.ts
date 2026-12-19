import { expect, test } from '@playwright/test';

for (const mode of ['remote', 'web']) test(`${mode} keeps the assistant live below toolbar menus`, async ({ page }) => {
  let captures = 0, paused = false;
  await page.route('http://127.0.0.1:1584/request', route => {
    const command = route.request().postDataJSON().command.request?.command;
    if (command?.action === 'activity') paused = !command.active;
    if (command?.action === 'capture') {
      const frame = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="40">
        <text x="12" y="22">Frame ${++captures}</text></svg>`;
      const image = { mimeType: 'image/svg+xml', data: Buffer.from(frame).toString('base64') };
      return route.fulfill({ json: { result: { image } } });
    }
    return route.fulfill({ json: { panelActivity: true, entries: [], supported: true } });
  });
  await page.goto(`/e2e/browser-extensions-harness.html?mode=${mode}&bridge=1`);
  await page.locator('.browser-extensions-toolbar > button').first().click();
  const panel = page.locator('.browser-panel-surface img');
  await expect(panel).toBeVisible();
  for (const [button, menu] of [['浏览器设置', '.browser-bookmark-settings'], ['扩展程序', '.browser-extensions-menu']]) {
    const trigger = page.getByRole('button', { name: button, exact: true });
    await trigger.click();
    await expect(page.locator(menu)).toBeVisible();
    const frame = await panel.getAttribute('src');
    await expect.poll(() => panel.getAttribute('src')).not.toBe(frame);
    expect(paused).toBe(false);
    await trigger.click();
    await expect(page.locator(menu)).toBeHidden();
  }
  await page.locator('.browser-side-panel > header [aria-pressed]').click();
  await expect.poll(() => paused).toBe(true);
});

for (const mode of ['local', 'remote', 'web']) for (const large of [false, true]) {
  test(`${mode} ${large ? 'dark narrow enlarged' : 'light wide default'} extensions`, async ({ page }, info) => {
    await page.setViewportSize({ width: large ? 960 : 1440, height: 900 });
    await page.goto(`/e2e/browser-extensions-harness.html?mode=${mode}${large ? '&dark=1&font=20' : ''}`);
    const site = 'https://reader.example.test/article';
    await page.route(site, route => route.fulfill({ contentType: 'text/html',
      body: '<title>Reader</title><textarea></textarea>' }));
    await page.getByRole('combobox').fill(site);
    await page.getByRole('combobox').press('Enter');
    const draft = page.frameLocator('.pm-browser-page iframe').getByRole('textbox');
    await draft.fill('unfinished draft');
    await page.getByRole('button', { name: '扩展程序', exact: true }).click();
    await expect(page.getByText('Remote AI 浏览器助手', { exact: true })).toBeVisible();
    await expect(page.getByText('Page marker', { exact: true })).toBeVisible();
    await expect(page.locator('.browser-extension-builtin img')).toBeVisible();
    await expect.poll(() => page.locator('.browser-extension-builtin img')
      .evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('extensions-menu.png') });
    await page.getByRole('button', { name: '固定到工具栏: Page marker', exact: true }).click();
    await expect(page.locator('.browser-extensions-toolbar > button[aria-label="Page marker"]')).toBeVisible();
    await page.getByRole('button', { name: '管理扩展程序', exact: true }).click();
    const manager = page.getByRole('tabpanel', { name: '管理扩展程序', exact: true });
    const managerTab = page.getByRole('tab', { name: '管理扩展程序', exact: true });
    await expect(managerTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(manager.getByText('无需安装，即可在网页旁聊天', { exact: false })).toBeVisible();
    await expect(page.locator('.browser-extensions-menu')).toBeHidden();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('extensions-manager.png') });
    await manager.getByRole('switch', { name: '停用扩展: Page marker' }).click();
    await expect(manager.getByRole('switch', { name: '启用扩展: Page marker' })).not.toBeChecked();
    await page.route('**/browser-extensions', route => route.fulfill({ json: { items: [{
      id: '01234567-1234-1234-1234-123456789abc', name: 'Page marker', version: '1.0',
      description: 'Mark passages while reading.', sha256: 'a'.repeat(64), size: 1024, permissions: ['storage'],
    }] } }));
    await manager.getByText('插件市场', { exact: true }).click();
    await expect(manager.getByText('Mark passages while reading.')).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('extensions-market.png') });
    await manager.getByRole('textbox', { name: '搜索扩展' }).fill('marker');
    await page.getByRole('tab').first().click();
    await expect(draft).toHaveValue('unfinished draft');
    await page.getByRole('button', { name: '扩展程序', exact: true }).click();
    await page.getByRole('button', { name: '管理扩展程序: Page marker', exact: true }).click();
    await expect(page.getByRole('tab')).toHaveCount(2);
    await expect(managerTab).toHaveAttribute('aria-selected', 'true');
    await expect(manager.getByRole('textbox', { name: '搜索扩展' })).toHaveValue('marker');
    await manager.locator('.ant-segmented').getByText('已安装', { exact: true }).click();
    await manager.getByRole('button', { name: '从 Chrome 导入', exact: true }).click();
    await expect(manager.getByText('Default · 1.0')).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('extensions-chrome-import.png') });
    await manager.getByRole('button', { name: '安装', exact: true }).click();
    await expect(manager.getByText('Imported extension', { exact: true })).toBeVisible();
    await manager.getByRole('button', { name: '浏览文件', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '选择扩展文件或文件夹', exact: true });
    await picker.getByRole('option', { name: 'C:/', exact: false }).dblclick();
    await picker.getByRole('option', { name: 'invalid.zip', exact: false }).click();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('extensions-file-browser.png') });
    await picker.getByRole('button', { name: '安装', exact: true }).click();
    await expect(manager.getByText('无法读取扩展', { exact: false })).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('extensions-unpacked-error.png') });
    const dropped = await page.evaluateHandle(() => {
      const data = new DataTransfer(); data.items.add(new File(['extension'], 'extension.zip')); return data;
    });
    await manager.locator('.browser-extension-drop').dispatchEvent('drop', { dataTransfer: dropped });
    await expect(manager.getByText('无法读取扩展', { exact: false })).toBeHidden();
    await expect(manager.getByText('Imported extension', { exact: true })).toHaveCount(2);
    expect(await manager.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.setViewportSize({ width: large ? 960 : 1440, height: 550 });
    const viewport = manager.getByRole('region', { name: '管理扩展程序' });
    expect(await viewport.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    await viewport.hover();
    await page.mouse.wheel(0, 1200);
    await expect(manager.locator('.browser-extension-note')).toBeInViewport();
    await page.getByRole('button', { name: '关闭 管理扩展程序', exact: true }).click();
    await expect(draft).toHaveValue('unfinished draft');
    await expect(page.getByRole('tab')).toHaveCount(1);
  });
}

for (const entry of ['provider', 'agentHub']) test(`${entry} opens the manager and its file picker`, async ({ page }) => {
  await page.goto(`/e2e/browser-extensions-harness.html?mode=local&entry=${entry}`);
  await page.getByRole('button', { name: '扩展程序', exact: true }).click();
  await page.getByRole('button', { name: '管理扩展程序', exact: true }).click();
  const manager = page.getByRole('tabpanel', { name: '管理扩展程序', exact: true });
  await manager.getByRole('button', { name: '浏览文件', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择扩展文件或文件夹' });
  await picker.getByRole('option', { name: 'C:/' }).dblclick();
  await expect(picker.getByRole('option', { name: 'invalid.zip', exact: false })).toBeVisible();
});

test('unsupported host and English offline copy', async ({ page }) => {
  await page.goto('/e2e/browser-extensions-harness.html?mode=web&unsupported=1&en=1');
  await page.getByRole('button', { name: 'Extensions', exact: true }).click();
  await page.getByRole('button', { name: 'Manage extensions', exact: true }).click();
  await expect(page.getByText('This device does not support installing Chrome extensions yet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import from Chrome', exact: true })).toBeDisabled();
  await expect(page.getByText('Chat beside a page', { exact: false })).toBeVisible();
});
