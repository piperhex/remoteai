import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { edit, swipeSlide, title } from './project-presentation-support';

const previewTest = test.extend({
  launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }),
});
const deck = readFileSync(new URL('./fixtures/milestones.pptx', import.meta.url));
const legacy = readFileSync(new URL('./fixtures/milestones-legacy.ppt', import.meta.url));
const presentationMime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const reply = '已整理好 **项目进度和交付清单**，共两页。\n\n'
  + ':codex-file-citation{path="C:/project/milestones.pptx" artifact_kind="presentation" purpose="output"}\n\n'
  + '也可以打开 [演示文稿](./milestones.pptx) 或查看 [附件副本](D:/attachments/review.pptx)。';
const next = '交付清单 / Review';
const first = '项目进度 / Milestones';

async function start(page: Page, info: TestInfo, mode: string, large = false, fallback = false) {
  const mobile = mode === 'mobile';
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: large ? 1024 : 1440, height: 880 });
  await page.addInitScript(enlarged => {
    if (window.top !== window) return;
    localStorage.setItem('codex-switch:global-font-size', enlarged ? '20' : '14');
    localStorage.setItem('codex-switch:gui-details-width', '840');
  }, large);
  await page.route('**/resource/review.pptx', route => route.fulfill({ contentType: presentationMime, body: deck }));
  const query = new URLSearchParams({ mode: mobile ? 'web' : mode, presentation: '1', reply });
  if (mobile) query.set('mobile', '1');
  if (large) query.set('dark', '1');
  if (fallback) query.set('previewUnavailable', '1');
  await page.goto('e2e/reply-resources-harness.html?' + query);
  await page.waitForFunction(() => 'setPreviewFiles' in window);
  await page.evaluate(files => {
    (window as unknown as { setPreviewFiles: (data: Record<string, string>) => void }).setPreviewFiles(files);
  }, { 'milestones.pptx': deck.toString('base64') });
  const main = page.locator('main').filter({ hasText: '交付清单' });
  const link = (name: string) => main.getByRole('button').filter({ hasText: name });
  const capture = (state: string) => page.screenshot({ animations: 'disabled', caret: 'initial',
    path: info.outputPath([mode, large ? 'dark-20px' : 'light-14px', state].join('-') + '.png') });
  const file = link('milestones.pptx');
  await expect(file).toHaveText('milestones.pptx');
  await expect(main).not.toContainText('codex-file-citation');
  await expect(file).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  expect((await file.boundingBox())!.width).toBeGreaterThan(70);
  return { file, link, capture };
}

async function dismissNotice(page: Page) {
  const close = page.frameLocator('.presentation-editor iframe').getByText('全部关闭', { exact: true });
  if (await close.isVisible()) await close.click();
}

previewTest('local opens an attached legacy PowerPoint file from the user message', async ({ page }, info) => {
  previewTest.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 880 });
  await page.route('**/resource/legacy.ppt', route => route.fulfill({
    contentType: 'application/vnd.ms-powerpoint', body: legacy,
  }));
  const query = new URLSearchParams({ mode: 'local', presentation: '1', pptAttachment: '1', reply });
  await page.goto('e2e/reply-resources-harness.html?' + query);
  await page.locator('.cs-message-attachment-button').click();
  const target = page.locator('.cs-message-attachment-preview button').filter({ hasText: 'legacy.ppt' });
  await expect(target).toBeVisible();
  await expect(page.locator('.cs-message-attachment-preview')).toContainText(legacy.length.toLocaleString('zh-CN'));
  await page.screenshot({ path: info.outputPath('local-light-14px-user-attachment.png'),
    caret: 'initial', animations: 'disabled' });
  await target.click();
  await expect(title(page, 'Milestones')).toBeVisible({ timeout: 25_000 });
  await edit(page, 'Milestones', '进度汇报 / Updated');
  const download = page.waitForEvent('download');
  await page.locator('.presentation-save').click();
  const copy = await download;
  expect(copy.suggestedFilename()).toBe('legacy.pptx');
  expect(strFromU8(unzipSync(readFileSync(await copy.path()))['ppt/slides/slide1.xml'])).toContain('Updated');
  await page.screenshot({ path: info.outputPath('local-light-14px-legacy-copy.png'),
    caret: 'initial', animations: 'disabled' });
});

previewTest('web opens a selected local presentation and protects edits during navigation', async ({ page }, info) => {
  previewTest.setTimeout(120_000);
  const { link, capture } = await start(page, info, 'web');
  await link('附件副本').click();
  const browser = page.locator('.website-preview-browser');
  const address = browser.getByLabel('页面地址', { exact: true });
  await address.fill('file:///C:/project/selected.pptx');
  await address.press('Enter');
  await browser.locator('.pm-browser-feedback input[type="file"]').setInputFiles({
    name: 'selected.pptx', mimeType: presentationMime, buffer: deck,
  });
  await expect(title(page, first)).toBeVisible({ timeout: 25_000 });
  await dismissNotice(page);
  await edit(page, first, '本地文件 / Local');
  await capture('local-file');
  await browser.getByRole('button', { name: '后退', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '放弃本次修改？' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  await expect(address).toHaveValue('file:///D:/attachments/review.pptx');
});

for (const mode of ['local', 'remote', 'web', 'mobile']) previewTest.describe(mode, () => {
  previewTest.use({ isMobile: mode === 'mobile', hasTouch: mode === 'mobile' });
  for (const large of [false, true]) {
    const variant = mode + (large ? ' dark' : ' light');
    previewTest(variant + ' opens a project presentation from a reply', async ({ page }, info) => {
      previewTest.setTimeout(120_000);
      const { file, link, capture } = await start(page, info, mode, large);
      await capture('message');
      await file.click();
      const frame = page.frameLocator('.office-preview iframe[title="milestones.pptx"]');
      await expect(frame.getByText(first)).toBeVisible({ timeout: 25_000 });
      await expect(page.locator('.office-tools [role=status]')).toHaveText('1 / 2');
      await capture('preview');
      if (mode === 'mobile') await swipeSlide(frame.locator('#paper'), 'left');
      else await page.getByRole('button', { name: '下一页', exact: true }).click();
      await expect(frame.getByText(next)).toBeVisible();
      await expect(page.locator('.office-tools [role=status]')).toHaveText('2 / 2');
      if (mode === 'mobile') await capture('swipe-left');
      await page.locator('.office-edit').click();
      const editor = page.locator('.presentation-editor');
      const iframe = editor.locator('iframe[title="milestones.pptx"]');
      await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts', { timeout: 25_000 });
      await expect(editor.locator('.presentation-save')).toBeEnabled({ timeout: 25_000 });
      await expect(editor.locator('.presentation-tools')).toContainText('2 / 2');
      await expect(title(page, next)).toBeVisible();
      await dismissNotice(page);
      const text = '交付清单 / Ready';
      await edit(page, next, text);
      await expect(page.locator('.pf-status')).toContainText('未保存');
      await capture('edit');
      await iframe.evaluate(element => { element.dataset.editor = 'retained'; });
      await page.getByRole('button', { name: '关闭详情抽屉', exact: true }).click();
      await expect(iframe).toBeHidden();
      await link('演示文稿').click();
      await expect(iframe).toBeVisible();
      await expect(iframe).toHaveAttribute('data-editor', 'retained');
      await expect(title(page, text)).toBeVisible();
      await editor.locator('.presentation-save').click();
      await expect(page.locator('.pf-status')).toContainText('已保存');
      await page.getByRole('button', { name: '重新加载文件' }).click();
      await expect(frame.getByText(first)).toBeVisible();
      await page.getByRole('button', { name: '下一页', exact: true }).click();
      await expect(frame.getByText(text)).toBeVisible();
      await capture('reopened');
      await expect(page.locator('.office-preview')).toHaveCount(1);
      await expect(page.locator('body')).not.toHaveAttribute('data-preview-reads');
      await expect(page.locator('body')).not.toHaveAttribute('data-text-read');
      await expect(page.locator('body')).not.toHaveAttribute('data-download-request');
    });
  }
  previewTest(mode + ' opens an out-of-project presentation as a copy', async ({ page }, info) => {
    previewTest.setTimeout(120_000);
    const { link, capture } = await start(page, info, mode, false, mode === 'remote');
    await link('附件副本').click();
    const editor = page.locator('.presentation-editor');
    const iframe = editor.locator('iframe[title="review.pptx"]');
    await expect(editor.locator('.presentation-save')).toBeEnabled({ timeout: 25_000 });
    await expect(iframe.contentFrame().locator('.pptxv-para:visible').filter({ hasText: first }).first()).toBeVisible();
    const body = page.locator('body');
    await expect(body).not.toHaveAttribute('data-text-read');
    if (mode !== 'local') await expect(body).toHaveAttribute('data-download-request',
      JSON.stringify({ threadId: 'resource-thread', path: 'D:/attachments/review.pptx' }));
    await expect(body).toHaveAttribute('data-transfers', '0');
    await dismissNotice(page);
    if (mode === 'mobile') {
      const canvas = iframe.contentFrame().locator('.pptxv-viewport');
      await swipeSlide(canvas, 'left', .15);
      await expect(title(page, next)).toBeVisible();
      await expect(editor.locator('.presentation-navigation span')).toHaveText('2 / 2');
      await capture('attachment-swipe-left');
      await swipeSlide(canvas, 'right', .15);
      await expect(title(page, first)).toBeVisible();
      await expect(editor.locator('.presentation-navigation span')).toHaveText('1 / 2');
      await capture('attachment-swipe-right');
    }
    const changed = '里程碑 / Q4';
    await edit(page, first, changed);
    await capture('attachment');
    if (mode === 'local') {
      await page.getByRole('button', { name: '关闭详情抽屉' }).click();
      await expect(page.locator('[data-details-panel]')).toBeHidden();
      await link('附件副本').click();
      await expect(iframe).toHaveCount(1);
      await expect(title(page, changed)).toBeVisible();
      await capture('attachment-resumed');
      await page.getByRole('button', { name: '关闭 review.pptx', exact: true }).click();
      const warning = page.getByRole('dialog', { name: '放弃本次修改？' });
      await expect(warning).toBeVisible();
      const cancel = warning.getByRole('button', { name: /取\s*消/ });
      await cancel.click({ trial: true });
      await expect(warning).toHaveCSS('opacity', '1');
      await capture('attachment-discard');
      await cancel.click();
      await expect(warning).toBeHidden();
      await expect(title(page, changed)).toBeVisible();
    }
    const saved = page.waitForEvent('download');
    await editor.locator('.presentation-save').click();
    const copy = await saved;
    expect(copy.suggestedFilename()).toBe('review.pptx');
    const bytes = readFileSync(await copy.path());
    expect(strFromU8(unzipSync(bytes)['ppt/slides/slide1.xml'])).toContain(changed);
  });
});
