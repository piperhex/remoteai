import { expect, test, type Page, type TestInfo } from '@playwright/test';

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
}

async function assertHttp(page: Page) {
  expect(await page.evaluate(() => ({ secure: isSecureContext, clipboard: Boolean(navigator.clipboard) })))
    .toEqual({ secure: false, clipboard: false });
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode}: HTTP copy button and remote image download`, async ({ page }, info) => {
    await page.goto(`/e2e/clipboard-http-harness.html?mode=${mode}`);
    await assertHttp(page);
    await page.getByRole('button', { name: '复制消息', exact: true }).click();
    await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
    const input = page.getByRole('textbox', { name: '检查粘贴结果' });
    await input.focus(); await page.keyboard.press('Control+v');
    await expect(input).toHaveValue('用于验证复制的消息内容');
    await page.getByRole('button', { name: '获取远程剪贴板' }).click();
    await expect(page.getByText('图片暂时无法复制到剪贴板，可以下载后使用。')).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载图片', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('clipboard.png');
    await capture(page, info, `${mode}-http-copy-image-save`);
  });

  test(`${mode}: HTTP composer menu supports manual keyboard and touch paste`, async ({ page }, info) => {
    const url = mode === 'web'
      ? `${info.project.metadata.webURL}e2e/composer-context-menu-harness.html?mode=web`
      : `/e2e/project-reference-harness.html?mode=${mode}`;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await assertHttp(page);
    const input = page.getByRole('textbox', { name: mode === 'local' ? '消息' : '聊天消息', exact: true });
    await input.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '粘贴', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '粘贴', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox').fill('手动粘贴第一行\n第二行');
    expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(400);
    await capture(page, info, `${mode}-http-manual-paste-light`);
    await dialog.getByRole('button', { name: '粘贴', exact: true }).click();
    expect(await input.evaluate(node => node instanceof HTMLTextAreaElement ? node.value : node.textContent))
      .toContain('手动粘贴第一行');
    await expect(input).toBeFocused();
    const bounds = (await input.boundingBox())!;
    const touch = { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0,
      clientX: bounds.x + 20, clientY: bounds.y + 12 };
    await input.dispatchEvent('pointerdown', touch);
    await expect(page.getByRole('menuitem', { name: '粘贴', exact: true })).toBeVisible();
    await input.dispatchEvent('pointerup', touch);
    await page.getByRole('menuitem', { name: '粘贴', exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toBeHidden();
    await capture(page, info, `${mode}-http-pasted`);
  });

  test(`${mode}: dark narrow manual paste keeps enlarged text visible`, async ({ page }, info) => {
    await page.setViewportSize({ width: 760, height: 620 });
    await page.goto(`/e2e/clipboard-http-harness.html?mode=${mode}&dark&font=20`);
    await page.getByRole('button', { name: '复制消息', exact: true }).click();
    await page.getByRole('button', { name: '粘贴到远程', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '粘贴', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox').focus(); await page.keyboard.press('Control+v');
    await expect(dialog.getByRole('textbox')).toHaveValue('用于验证复制的消息内容');
    expect(await page.locator('body').getAttribute('data-pasted')).toBeNull();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await capture(page, info, `${mode}-http-manual-paste-dark-narrow-20px`);
    await dialog.getByRole('button', { name: '粘贴', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-pasted',
      JSON.stringify({ format: 'text', text: '用于验证复制的消息内容' }));
  });
}

test('HTTP image menu exposes the same download on right-click and touch long-press', async ({ page }, info) => {
  await page.goto('/e2e/image-viewer-drag-harness.html?mode=web');
  await assertHttp(page);
  await page.getByRole('button', { name: '放大查看：拖动测试', exact: true }).click();
  const stage = page.locator('.cs-image-stage');
  await stage.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制图片', exact: true }).click();
  await expect(page.getByText('图片暂时无法复制到剪贴板，可以下载后使用。')).toBeVisible();
  await stage.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: '下载图片', exact: true })).toBeVisible();
  await expect(page.locator('.ant-dropdown:visible')).toHaveCSS('opacity', '1');
  await capture(page, info, 'web-http-image-save-menu');
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: '下载图片', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('image.png');
  const bounds = (await stage.boundingBox())!;
  const pointer = { pointerId: 9, pointerType: 'touch', isPrimary: true, button: 0,
    clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 };
  await stage.dispatchEvent('pointerdown', pointer);
  await expect(page.getByRole('menuitem', { name: '下载图片', exact: true })).toBeVisible();
  await stage.dispatchEvent('pointerup', pointer);
});

test('HTTP terminal preserves bracketed manual paste', async ({ page }, info) => {
  await page.goto('/e2e/terminal-harness.html');
  await page.getByRole('button', { name: '切换终端' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('Windows PowerShell');
  await page.evaluate(() => window.terminalHarness.output('\x1b[?2004h'));
  await page.locator('.xterm-screen').click({ button: 'right' });
  const dialog = page.getByRole('dialog', { name: '粘贴', exact: true });
  await dialog.getByRole('textbox').fill('first\nsecond');
  await capture(page, info, 'terminal-http-manual-paste');
  await dialog.getByRole('button', { name: '粘贴', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.terminalHarness.snapshot().writes))
    .toEqual(['\x1b[200~first\rsecond\x1b[201~']);
});

test('HTTP CodeMirror replaces the saved selection after manual paste', async ({ page }, info) => {
  await page.goto('/e2e/project-browser-harness.html?mode=local');
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await page.getByRole('treeitem', { name: 'notes.txt', exact: true }).click();
  const editor = page.getByRole('textbox', { name: '文件内容', exact: true });
  await editor.fill('old selection'); await editor.press('Control+a');
  const point = await editor.evaluate(() => {
    const bounds = window.getSelection()!.getRangeAt(0).getClientRects()[0];
    return { x: bounds.x + 4, y: bounds.y + bounds.height / 2 };
  });
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await page.getByRole('menuitem', { name: '粘贴', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '粘贴', exact: true });
  await dialog.getByRole('textbox').fill('new text');
  await capture(page, info, 'editor-http-manual-paste');
  await dialog.getByRole('button', { name: '粘贴', exact: true }).click();
  await expect(editor).toContainText('new text');
  await expect(editor).not.toContainText('old selection');
});

test('HTTP Web account import accepts manual JSON paste', async ({ page }, info) => {
  let imported: unknown;
  await page.route('**/sync/accounts/import', async route => {
    imported = route.request().postDataJSON();
    await route.fulfill({ json: { importedCount: 1, skippedCount: 0, skipped: [] } });
  });
  await page.goto('/e2e/clipboard-http-harness.html?mode=web&account');
  await page.getByRole('button', { name: /从剪贴板导入/ }).click();
  const dialog = page.getByRole('dialog', { name: '粘贴', exact: true });
  await dialog.getByRole('textbox').fill('{"example":"test-only"}');
  await capture(page, info, 'web-http-account-manual-paste');
  await dialog.getByRole('button', { name: '粘贴', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-account-imported', 'true');
  expect(imported).toEqual({ content: '{"example":"test-only"}' });
});

test('HTTP Web authorization code copies to the accessing device', async ({ page }) => {
  await page.route('**/sync/accounts/oauth/start', route => route.fulfill({ json: {
    sessionId: 'clipboard-fixture', verificationUrl: `${new URL(page.url()).origin}/verification`,
    userCode: 'TEST-1234', interval: 30, expiresIn: 300,
  } }));
  await page.route('**/sync/accounts/oauth/clipboard-fixture/poll', route => route.fulfill({ json: { status: 'pending' } }));
  await page.goto('/e2e/clipboard-http-harness.html?mode=web&account');
  await page.getByRole('button', { name: /ChatGPT 授权/ }).click();
  await page.getByRole('button', { name: '复制验证码', exact: true }).click();
  await expect(page.getByText('验证码已复制', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  const input = page.getByRole('textbox', { name: '检查粘贴结果' });
  await input.focus(); await page.keyboard.press('Control+v');
  await expect(input).toHaveValue('TEST-1234');
});

test('HTTP Web account import discards manual paste after the account sheet unmounts', async ({ page }) => {
  const imports: string[] = [];
  await page.route('**/sync/accounts/import', async route => {
    imports.push(route.request().postData() ?? '');
    await route.fulfill({ json: { importedCount: 1, skippedCount: 0, skipped: [] } });
  });
  await page.goto('/e2e/clipboard-http-harness.html?mode=web&account');
  await page.getByRole('button', { name: /从剪贴板导入/ }).click();
  const dialog = page.getByRole('dialog', { name: '粘贴', exact: true });
  await dialog.getByRole('textbox').fill('{"example":"stale-paste"}');
  await page.evaluate(() => window.dispatchEvent(new Event('clipboard-fixture-unmount')));
  await dialog.getByRole('button', { name: '粘贴', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.waitForLoadState('networkidle');
  expect(imports).toEqual([]);
});
