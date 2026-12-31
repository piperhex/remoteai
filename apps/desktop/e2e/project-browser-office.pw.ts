import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import desktopConfig from '../src-tauri/tauri.conf.json' with { type: 'json' };
import { swipeSlide } from './project-presentation-support';

const names = ['field-notes.docx', 'milestones.pptx'];
const files = Object.fromEntries(names.map(name => [name, readFileSync(join('e2e/fixtures', name), 'base64')]));
test.setTimeout(120_000);
test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

async function prepareOfficeFiles(page: Page, mode: string, samples: Record<string, string>) {
  await page.waitForFunction(() => 'setPreviewFiles' in window);
  const desktop = mode === 'local' || mode === 'remote';
  const policy = Object.entries(desktopConfig.app.security.csp).map(([key, value]) => `${key} ${value}`).join('; ');
  await page.evaluate(({ data, csp }) => {
    (window as unknown as { setPreviewFiles: (files: Record<string, string>) => void }).setPreviewFiles(data);
    if (csp) {
      const meta = document.createElement('meta');
      meta.httpEquiv = 'Content-Security-Policy';
      meta.content = csp;
      document.head.append(meta);
    }
  }, { data: samples, csp: desktop ? policy : '' });
}

async function expectEmbeddedImage(frame: FrameLocator) {
  const image = frame.locator('img, svg image').first();
  await expect(image).toBeVisible();
  // A blocked image can still have a layout box. Check the embedded pixels were decoded.
  await expect.poll(() => image.evaluate(async element => {
    if (element instanceof HTMLImageElement) return element.naturalWidth;
    const probe = new Image();
    probe.src = (element as SVGImageElement).href.baseVal;
    return probe.decode().then(() => probe.naturalWidth, () => 0);
  })).toBeGreaterThan(0);
}

test.describe('slide gestures', () => {
  test.use({ hasTouch: true });
  for (const mode of ['local', 'remote', 'web', 'mobile']) test.describe(mode, () => {
    test.use({ isMobile: mode === 'mobile' });
    test('swipes change one slide and zoomed slides pan without paging', async ({ page }, info) => {
      await page.setViewportSize(mode === 'mobile' ? { width: 390, height: 844 } : { width: 1360, height: 850 });
      await page.goto('/e2e/project-browser-harness.html?mode=' + mode + (mode === 'remote' ? '&dark' : ''));
      await prepareOfficeFiles(page, mode, files);
      if (mode === 'mobile') await page.getByRole('button', { name: '打开工具', exact: true }).click();
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      await page.getByRole('treeitem', { name: names[1], exact: true }).click();
      const slide = page.locator('.office-preview iframe');
      const frame = slide.contentFrame();
      const position = page.locator('.office-tools [role=status]');
      const capture = (state: string) => page.screenshot({ path: info.outputPath(mode + '-' + state + '.png'),
        animations: 'disabled', caret: 'initial' });
      await expect(position).toHaveText('1 / 2', { timeout: 20_000 });
      await expectEmbeddedImage(frame);
      await capture('first');
      await swipeSlide(frame.locator('#paper'), 'left');
      await expect(position).toHaveText('2 / 2');
      await expect(frame.getByText('交付清单 / Review')).toBeVisible();
      await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeDisabled();
      await capture('left');
      await swipeSlide(slide, 'right');
      await expect(position).toHaveText('1 / 2');
      await expect(frame.getByText('项目进度 / Milestones')).toBeVisible();
      await expect(page.getByRole('button', { name: '上一页', exact: true })).toBeDisabled();
      await capture('right');
      await page.getByRole('button', { name: '放大', exact: true }).click();
      await expect(page.getByRole('button', { name: '适应窗口', exact: true })).toBeEnabled();
      await swipeSlide(slide, 'left', .2);
      await expect.poll(() => frame.locator('html').evaluate(root => root.scrollLeft)).toBeGreaterThan(0);
      await expect(position).toHaveText('1 / 2');
      await capture('pan');
    });
  });
});

test('a missing Office script can retry and malformed documents fail separately', async ({ page }, info) => {
  await page.route('**/office-preview/docx.js', route => route.abort(), { times: 1 });
  await page.goto('/e2e/project-browser-harness.html?mode=local&dark');
  const broken = Buffer.from('not an Office archive').toString('base64');
  await prepareOfficeFiles(page, 'local', { ...files, 'broken.docx': broken, 'broken.pptx': broken });
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  const open = (name: string) => page.getByRole('treeitem', { name, exact: true }).click();
  await open(names[0]);
  await page.locator('iframe[title="field-notes.docx"]').waitFor({ state: 'attached' });
  await page.evaluate(() => window.postMessage({ opening: true, page: 1, count: 1 }, '*'));
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('加载失败', { timeout: 8_000 });
  await page.screenshot({ path: info.outputPath('office-startup-error.png') });
  await alert.getByRole('button').click();
  const word = page.frameLocator('iframe[title="field-notes.docx"]');
  await expect(word.locator('section.docx')).toHaveCount(1);
  await expect(word.getByText('项目周报 / Field notes')).toBeVisible();
  for (const name of ['broken.docx', 'broken.pptx']) {
    await open(name);
    await expect(alert).toContainText('确认文件可访问且格式和大小受支持');
    await expect(alert.getByRole('button')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(name + '-error.png') });
  }
  await open(names[1]);
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(page.locator('.office-tools [role=status]')).toHaveText('2 / 2');
  await page.getByRole('button', { name: '关闭文件 milestones.pptx', exact: true }).click();
  await open(names[1]);
  await expect(page.locator('.office-tools [role=status]')).toHaveText('1 / 2');
});

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  test(`${mode} previews mixed-language Office files in an isolated reader`, async ({ page }, info) => {
    const scripts: string[] = [];
    const external: string[] = [];
    await page.setViewportSize(mode === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 800 });
    page.on('request', request => {
      const url = request.url();
      if (url.includes('/office-preview/')) scripts.push(url.split('/').at(-1)!);
      if (/^https?:/.test(url) && new URL(url).hostname !== '127.0.0.1') external.push(url);
    });
    await page.goto(`/e2e/project-browser-harness.html?refreshHost&mode=${mode}`);
    await prepareOfficeFiles(page, mode, files);
    if (mode === 'mobile') await page.getByRole('button', { name: '打开工具', exact: true }).click();
    await page.getByRole('button', { name: '文件浏览', exact: true }).click();
    expect(scripts).toEqual([]);
    for (const name of names) {
      await page.getByRole('treeitem', { name, exact: true }).click();
      const iframe = page.locator(`iframe[title="${name}"]`);
      await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
      const frame = iframe.contentFrame();
      const slides = name.endsWith('.pptx');
      await expect(frame.getByText(slides ? '项目进度 / Milestones' : '项目周报 / Field notes')).toBeVisible();
      await expectEmbeddedImage(frame);
      await expect(frame.locator('iframe, object, embed')).toHaveCount(0);
      await expect(frame.getByText('Embedded HTML fixture')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`${mode}-${slides ? 'slides' : 'word'}.png`) });
      if (slides) {
        await page.getByRole('button', { name: '下一页', exact: true }).click();
        await expect(frame.getByText('交付清单 / Review')).toBeVisible();
        await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeDisabled();
      }
      await expect(frame.getByText('In review')).toBeVisible();
      const width = (await frame.locator('#paper').boundingBox())!.width;
      await page.getByRole('button', { name: '放大', exact: true }).click();
      await expect(page.getByRole('button', { name: '适应窗口', exact: true })).toHaveText('125%');
      await expect.poll(async () => (await frame.locator('#paper').boundingBox())!.width).toBeGreaterThan(width * 1.2);
      await expect(page.getByRole('button', { name: '适应窗口', exact: true })).toBeEnabled();
      await page.screenshot({ path: info.outputPath(`${mode}-${slides ? 'slide-2' : 'word'}-zoom.png`) });
      if (mode === 'mobile' && !slides) await page.getByRole('button', { name: '返回文件列表' }).click();
    }
    if (mode === 'local') {
      const frame = page.frameLocator('iframe[title="milestones.pptx"]');
      await frame.locator('#paper').evaluate(paper => { paper.dataset.refreshCheck = 'retained'; });
      await page.getByRole('button', { name: '切换主题', exact: true }).click();
      await expect(frame.locator('#paper')).toHaveAttribute('data-refresh-check', 'retained');
      await expect(frame.getByText('交付清单 / Review')).toBeVisible();
    }
    expect(scripts).toEqual(['docx.js', 'pptx.js']);
    expect(external).toEqual([]);
  });
}
