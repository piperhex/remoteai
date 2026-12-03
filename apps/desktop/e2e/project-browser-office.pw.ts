import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const names = ['field-notes.docx', 'milestones.pptx'];
const files = Object.fromEntries(names.map(name => [name, readFileSync(join('e2e/fixtures', name), 'base64')]));
test.setTimeout(120_000);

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
    await page.waitForFunction(() => 'setPreviewFiles' in window);
    await page.evaluate(data => (window as unknown as {
      setPreviewFiles: (files: Record<string, string>) => void;
    }).setPreviewFiles(data), files);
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
      await expect(frame.locator('img, svg image').first()).toBeVisible();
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
