import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { draw } from './image-annotation-helpers';

async function sampleJpeg(page: Page) {
  return page.evaluate(async () => {
    const icon = new Image();
    icon.src = '/src-tauri/icons/128x128.png';
    await icon.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 480; canvas.height = 300;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#e5efed'; context.fillRect(0, 0, 480, 300);
    context.drawImage(icon, 140, 50, 200, 200);
    return canvas.toDataURL('image/jpeg');
  });
}

async function nativeBridge(page: Page, path: string) {
  await page.route('**/__copied_image__', async route => {
    const bytes = await readFile(path);
    await route.fulfill({ body: bytes, contentType: 'image/jpeg' });
  });
  await page.addInitScript(filePath => {
    Object.assign(window, { __TAURI_INTERNALS__: {
      async invoke(command: string, args?: { request?: { path?: string } }) {
        if (!document.body.dataset.copiedImage) {
          return command === 'codex_gui_clipboard_files' || command === 'codex_gui_remote_clipboard_images' ? [] : null;
        }
        if (command === 'codex_gui_clipboard_files') return [{ kind: 'file', name: 'photo.JPG', path: filePath }];
        if (command === 'codex_gui_remote_clipboard_images' || command === 'codex_gui_attachment_preview') {
          if (command === 'codex_gui_attachment_preview' && args?.request?.path !== filePath) throw Error('Wrong file');
          const bytes = new Uint8Array(await (await fetch('/__copied_image__')).arrayBuffer());
          const data = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
          return command === 'codex_gui_attachment_preview' ? { url: 'data:image/jpeg;base64,' + data }
            : [{ data, mimeType: 'image/jpeg' }];
        }
        return null;
      },
      transformCallback: () => 1, unregisterCallback: () => {},
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    } });
  }, path);
}

async function pasteImage(input: Locator, source: string, copiedFile: boolean) {
  await input.evaluate((element, { source, copiedFile }) => {
    if (copiedFile) document.body.dataset.copiedImage = 'true';
    const bytes = Uint8Array.from(atob(source.split(',')[1]), char => char.charCodeAt(0));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(copiedFile ? new File([bytes], 'photo.JPG')
      : new File([bytes], 'clipboard.jpeg', { type: 'image/jpeg' }));
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, { source, copiedFile });
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode}: a copied JPG stays original after closing annotation without changes`, async ({ page }, info) => {
    const path = info.outputPath('photo.JPG');
    if (mode !== 'web') await nativeBridge(page, path);
    await page.goto(mode === 'web' ? '/e2e/image-preview-annotation-harness.html?mode=web'
      : `/e2e/project-reference-harness.html?mode=${mode}`);
    const source = await sampleJpeg(page);
    const bytes = Buffer.from(source.split(',')[1], 'base64');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    await pasteImage(page.getByRole('textbox', { name: /^(聊天)?消息$/ }), source, true);
    await page.getByRole('button', { name: '标注图片 1', exact: true }).click();
    const editor = page.frameLocator('iframe[title="图片标注"]');
    await editor.getByRole('button', { name: '完成', exact: true }).click();
    await expect(page.locator('iframe[title="图片标注"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`${mode}-original-draft.png`) });
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const payload = () => page.evaluate(() => document.body.dataset.sent ? JSON.parse(document.body.dataset.sent)
      : (window as unknown as { imageAnnotationFixture?: { sent: unknown[] } }).imageAnnotationFixture?.sent[0]);
    await expect.poll(payload).toMatchObject(mode === 'local'
      ? { images: [], attachments: [{ path, kind: 'file' }] } : { images: [source] });
    expect(await readFile(path)).toEqual(bytes);
  });

  test(`${mode}: a copied JPG shares the image row and sends only the saved edit`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    const path = info.outputPath('photo.JPG');
    if (mode !== 'web') await nativeBridge(page, path);
    await page.goto(mode === 'web' ? '/e2e/image-preview-annotation-harness.html?mode=web'
      : `/e2e/project-reference-harness.html?mode=${mode}`);
    const input = page.getByRole('textbox', { name: /^(聊天)?消息$/ });
    await input.fill('请看第二张图中标出的位置。');
    const source = await sampleJpeg(page);
    const bytes = Buffer.from(source.split(',')[1], 'base64');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    await pasteImage(input, source, false);
    await expect(page.getByRole('button', { name: '标注图片 1' })).toBeVisible();
    await pasteImage(input, source, true);
    const edit = page.getByRole('button', { name: '标注图片 2' });
    await expect(edit).toBeVisible();
    const cards = page.locator(mode === 'local' ? '[aria-label="图片附件"] img' : '.chat-attachment-preview img');
    await expect(cards).toHaveCount(2);
    const boxes = await cards.evaluateAll(images => images.map(image => image.getBoundingClientRect().top));
    expect(boxes[0]).toBe(boxes[1]);
    const draft = input.locator(mode === 'local' ? 'xpath=ancestor::div[.//button[@aria-label="标注图片 2"]][1]'
      : 'xpath=ancestor::form[1]');
    await draft.screenshot({ path: info.outputPath(`${mode}-pasted.png`) });
    const original = await cards.nth(1).getAttribute('src');
    const editor = page.frameLocator('iframe[title="图片标注"]');
    await edit.click();
    await draw(page);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await expect(cards.nth(1)).toHaveAttribute('src', original!);
    await edit.click();
    await draw(page);
    await page.screenshot({ path: info.outputPath(`${mode}-annotating.png`) });
    await editor.getByRole('button', { name: '完成', exact: true }).click();
    await expect(page.locator('iframe[title="图片标注"]')).toHaveCount(0);
    await expect(cards).toHaveCount(2);
    const images = await cards.evaluateAll(items => items.map(item => item.getAttribute('src')));
    expect(images[0]).toBe(source);
    expect(images[1]).not.toBe(original);
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const payload = () => page.evaluate(() => document.body.dataset.sent ? JSON.parse(document.body.dataset.sent)
      : (window as unknown as { imageAnnotationFixture?: { sent: unknown[] } }).imageAnnotationFixture?.sent[0]);
    await expect.poll(payload).toMatchObject({ images });
    expect((await payload()).attachments ?? []).toEqual([]);
    expect(await readFile(path)).toEqual(bytes);
  });
}
