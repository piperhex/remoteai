import { expect, test, type Locator, type Page } from '@playwright/test';

async function copyText(page: Page, text: string) {
  await page.evaluate(value => {
    const source = document.createElement('textarea');
    source.value = value; document.body.append(source); source.select();
    if (!document.execCommand('copy')) throw new Error('Fixture could not copy text');
    source.remove();
  }, text);
}

async function pasteImage(input: Locator) {
  await input.evaluate(element => {
    const canvas = document.createElement('canvas'); canvas.width = 40; canvas.height = 40;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#28837f'; context.fillRect(0, 0, 40, 40);
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), value => value.charCodeAt(0));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([bytes], 'clipboard.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
}

async function installNativeClipboard(page: Page) {
  await page.addInitScript(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {
      invoke: async (command: string) => {
        if (command === 'codex_gui_remote_clipboard_images' || command === 'codex_gui_clipboard_files') {
          document.body.dataset.nativeClipboardRead = 'true';
          return [];
        }
        if (command === 'get_dream_skin_status') return { installed: false };
        return null;
      },
      transformCallback: () => 1, unregisterCallback: () => {},
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    } });
  });
}

for (const mode of ['hosted', 'remote', 'local', 'web']) {
  test(`${mode}: text shortcuts do not report image errors and image paste still works`, async ({ page }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('**/src/pages/codexGui/remote/useRemoteGui.ts', route => route.fulfill({
      contentType: 'application/javascript',
      body: 'export { useRemoteGui } from "/e2e/clipboard-workspace-fixture.ts";',
    }));
    await page.route('**/__codex_switch__/api/invoke', route => route.fulfill({ json: { ok: true, result: null } }));
    if (mode === 'remote' || mode === 'local') await installNativeClipboard(page);
    const url = mode === 'web' ? `${info.project.metadata.webURL}e2e/composer-context-menu-harness.html?mode=web`
      : mode === 'local' ? '/e2e/project-reference-harness.html?mode=local'
      : `/e2e/clipboard-workspace-${mode === 'remote' ? 'native-' : ''}harness.html`;
    await page.goto(url);
    expect(await page.evaluate(() => isSecureContext)).toBe(false);
    const input = page.getByRole('textbox', { name: mode === 'local' ? '消息' : '聊天消息', exact: true });
    await expect(input).toBeEditable({ timeout: 20_000 });
    const value = () => input.evaluate(element => element instanceof HTMLTextAreaElement
      ? element.value : element.textContent);
    for (const shortcut of ['Control+v', 'Shift+Insert']) {
      await input.fill(''); await copyText(page, 'Antigravity');
      await input.focus(); await page.keyboard.press(shortcut);
      await expect.poll(value).toBe('Antigravity');
      await expect(page.getByText('图片粘贴失败，请重新复制后再试。', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /移除图片/ })).toHaveCount(0);
    }
    await page.screenshot({ path: info.outputPath(`${mode}-text-paste.png`) });
    if (mode === 'remote' || mode === 'local') {
      await expect(page.locator('body')).toHaveAttribute('data-native-clipboard-read', 'true');
    }
    await pasteImage(input);
    await expect(page.getByRole('button', { name: /移除图片/ })).toHaveCount(1);
    await expect.poll(value).toBe('Antigravity');
    await page.screenshot({ path: info.outputPath(`${mode}-image-paste.png`) });
    expect(errors).toEqual([]);
  });
}
