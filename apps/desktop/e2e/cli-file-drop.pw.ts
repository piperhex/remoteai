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

async function nativeFiles(page: Page, mode: string, ready?: Promise<void>) {
  await nativeShell(page);
  const reads: unknown[] = [];
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'codex_gui_dropped_files') {
      reads.push(args.request);
      await ready;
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

function drag(input: Locator, type: 'over' | 'leave' | 'drop', web: boolean) {
  return input.evaluate((element, { type, web, paths, files }) => {
    if (web) {
      const dataTransfer = new DataTransfer();
      for (const file of files) {
        const bytes = Uint8Array.from(atob(file.data), value => value.charCodeAt(0));
        dataTransfer.items.add(new File([bytes], file.name, { type: file.mimeType }));
      }
      element.dispatchEvent(new DragEvent(type === 'drop' ? type : 'drag' + type,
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

const frameStyle = (composer: Locator) => composer.evaluate(node => {
  const { borderColor, boxShadow, outlineStyle } = getComputedStyle(node);
  return { borderColor, boxShadow, outlineStyle };
});

async function openComposer(page: Page, mode: string, narrow = false) {
  const web = mode === 'web';
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  await localBackend(page);
  let finish!: () => void;
  const ready = new Promise<void>(resolve => { finish = resolve; });
  const reads = web ? [] : await nativeFiles(page, mode, mode === 'local' ? ready : undefined);
  const url = `/e2e/cli-gui-harness.html?mode=${mode}${web ? '' : '&native'}`;
  await page.goto(url + (narrow ? '&dark' : ''));
  await page.getByRole('button', { name: '评审界面改动', exact: true }).click();
  if (narrow) await page.setViewportSize({ width: 884, height: 790 });
  const input = page.getByRole('textbox', { name: /^(聊天)?消息$/ });
  await input.fill('请检查这三个附件。');
  const composer = page.locator(mode === 'local' ? '[data-project-bar] ~ div' : '.chat-composer')
    .filter({ has: input });
  const capture = (state: string) => page.screenshot({ animations: 'disabled', scale: 'css', caret: 'initial',
    path: `../../.codex-tmp/agenthub-drop/${mode}-${state}.png` });
  return { input, composer, reads, finish, capture, focused: await frameStyle(composer) };
}

async function expectSingleFrame(composer: Locator, local: boolean) {
  await expect(composer).toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
  await expect(composer).toHaveCSS('box-shadow', 'none');
  if (!local) {
    await expect(composer).toHaveCSS('outline-style', 'dashed');
    await expect(composer.locator('.chat-composer-field')).toHaveCSS('outline-style', 'none');
    return;
  }
  await expect(composer).toHaveCSS('outline-style', 'none');
  const hint = composer.locator('..').locator(':scope > [role="status"]');
  await expect(hint).toHaveCSS('border-style', 'dashed');
  const box = (await composer.boundingBox())!;
  const overlay = (await hint.boundingBox())!;
  expect(overlay).toMatchObject({ x: box.x, width: box.width });
  expect(overlay.y).toBeLessThanOrEqual(box.y);
  expect(overlay.y + overlay.height).toBeGreaterThanOrEqual(box.y + box.height);
}

test.use({ deviceScaleFactor: 2, viewport: { width: 1360, height: 850 } });
for (const mode of ['local', 'remote', 'web']) {
  const web = mode === 'web';
  test(`macOS Retina ${mode}: cancel drag in a narrow dark window and restore focus styling`, async ({ page }) => {
    const { input, composer, reads, focused, capture } = await openComposer(page, mode, true);
    const bounds = await composer.boundingBox();
    await drag(input, 'over', web);
    await expectSingleFrame(composer, mode === 'local');
    expect(await composer.boundingBox()).toEqual(bounds);
    await capture('narrow-hover');
    await drag(input, 'leave', web);
    await expect(page.locator('[data-file-dragging=true]')).toHaveCount(0);
    await expect(input).toBeFocused();
    expect(await frameStyle(composer)).toEqual(focused);
    expect(await draftText(input)).toBe('请检查这三个附件。');
    expect(reads).toHaveLength(0);
    await capture('narrow-leave');
  });

  test(`macOS Retina ${mode}: drop a document, video and image together in AgentHub`, async ({ page }) => {
    const { input, composer, reads, finish, focused, capture } = await openComposer(page, mode);
    await drag(input, 'over', web);
    await expect(page.locator('[data-file-dragging=true]')).toBeVisible();
    await expectSingleFrame(composer, mode === 'local');
    await capture('hover');
    await drag(input, 'drop', web);
    await expect(page.locator('[data-file-dragging=true]')).toHaveCount(0);
    if (mode === 'local') {
      await expect(page.getByRole('status').filter({ hasText: '正在添加附件…' })).toBeVisible();
      await expectSingleFrame(composer, true);
      await capture('reading');
      finish();
    }
    await expect(page.locator('.cs-attachment-trigger')).toHaveText(['说明.txt', '录屏.mp4']);
    const image = page.locator(':is([aria-label="图片附件"], .chat-attachment-previews) img');
    await expect(image).toHaveCount(1);
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    expect(await frameStyle(composer)).toEqual(focused);
    expect(await draftText(input)).toBe('请检查这三个附件。');
    expect(reads).toEqual(web ? [] : [expect.objectContaining({ mode, paths })]);
    await capture('attached');
  });
}
