import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { draftText, localBackend, nativeShell } from './cli-gui-support';

const imageData = readFileSync(new URL('../src-tauri/icons/128x128@2x.png', import.meta.url), 'base64');
const videoData = readFileSync(new URL('./fixtures/video-preview.mp4', import.meta.url), 'base64');
const files = [
  { name: '说明.txt', mimeType: 'text/plain', data: Buffer.from('notes').toString('base64') },
  { name: '录屏.mp4', mimeType: 'video/mp4', data: videoData },
  { name: '图片.png', mimeType: 'image/png', data: imageData },
];
const references = files.map(({ name }) => ({ kind: 'file', path: '/Users/test/Desktop/' + name, name }));
const paths = references.map(file => file.path);

async function nativeFiles(page: Page, mode: string) {
  await nativeShell(page);
  const reads: unknown[] = [];
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'codex_gui_dropped_files') {
      reads.push(args.request);
      const result = mode === 'local' ? { references, files: [] } : { references: [], files };
      return route.fulfill({ json: { ok: true, result } });
    }
    if (command === 'codex_gui_attachment_preview') {
      return route.fulfill({ json: { ok: true, result: { url: 'data:image/png;base64,' + imageData } } });
    }
    await route.fallback();
  });
  return reads;
}

function drag(input: Locator, type: 'over' | 'drop', web: boolean) {
  return input.evaluate((element, { type, web, paths, files }) => {
    if (web) {
      const dataTransfer = new DataTransfer();
      for (const file of files) {
        const bytes = Uint8Array.from(atob(file.data), value => value.charCodeAt(0));
        dataTransfer.items.add(new File([bytes], file.name, { type: file.mimeType }));
      }
      element.dispatchEvent(new DragEvent(type === 'over' ? 'dragover' : type,
        { dataTransfer, bubbles: true, cancelable: true }));
      return;
    }
    // Wry sends macOS window points even at 2x. The input sits near the bottom of the window.
    const bounds = element.getBoundingClientRect();
    const position = { x: Math.floor(bounds.x + bounds.width / 2), y: Math.floor(bounds.y + bounds.height / 2) };
    const shell = window as unknown as { emitNativeTestEvent: (name: string, value: unknown) => void };
    shell.emitNativeTestEvent('tauri://drag-' + type, { position, paths });
  }, { type, web, paths, files: web ? files : [] });
}

test.use({ deviceScaleFactor: 2, viewport: { width: 1360, height: 850 } });
for (const mode of ['local', 'remote', 'web']) {
  test(`macOS Retina ${mode}: drop a document, video and image together in AgentHub`, async ({ page }) => {
    const web = mode === 'web';
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
    await localBackend(page);
    const reads = web ? [] : await nativeFiles(page, mode);
    await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}${web ? '' : '&native'}`);
    await page.getByRole('button', { name: '评审界面改动', exact: true }).click();
    const input = page.getByRole('textbox', { name: /^(聊天)?消息$/ });
    await input.fill('请检查这三个附件。');
    await drag(input, 'over', web);
    await expect(page.locator('[data-file-dragging=true]')).toBeVisible();
    const capture = (state: string) => page.screenshot({ animations: 'disabled', scale: 'css',
      path: `../../.codex-tmp/agenthub-drop/${mode}-${state}.png` });
    await capture('hover');
    await drag(input, 'drop', web);
    await expect(page.locator('[data-file-dragging=true]')).toHaveCount(0);
    await expect(page.locator('.cs-attachment-trigger')).toHaveText(['说明.txt', '录屏.mp4']);
    const image = page.locator(':is([aria-label="图片附件"], .chat-attachment-previews) img');
    await expect(image).toHaveCount(1);
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    expect(await draftText(input)).toBe('请检查这三个附件。');
    expect(reads).toEqual(web ? [] : [expect.objectContaining({ mode, paths })]);
    await capture('attached');
  });
}
