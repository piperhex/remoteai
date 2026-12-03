import { expect, test } from '@playwright/test';
import { verifyImageEditorLayout } from '../../../shared/testing/imageEditorLayout.mts';
import { verifyImageEditorLine } from '../../../shared/testing/imageEditorLine.mts';

for (const mode of ['local', 'remote']) {
  test(`${mode}: straight line connects the endpoints of a bent drag`, async ({ page }, info) => {
    if (mode === 'local') {
      await page.goto('/e2e/image-attachments-harness.html');
      await page.getByRole('button', { name: '标注图片 1', exact: true }).click();
    } else {
      await page.goto('/e2e/image-preview-annotation-harness.html?mode=remote');
      await page.getByRole('button', { name: '放大查看：界面截图', exact: true }).click();
      await page.getByRole('button', { name: '标注', exact: true }).click();
    }
    await verifyImageEditorLine(page, info, mode);
  });
}

for (const mode of ['local', 'remote']) for (const fontSize of [14, 20]) {
  test(`${mode}: fixed controls and growing canvas at font ${fontSize}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await page.addInitScript(size => localStorage.setItem('codex-switch:global-font-size', String(size)), fontSize);
    const dark = fontSize === 20 ? '&dark' : '';
    if (mode === 'local') {
      await page.goto(`/e2e/image-attachments-harness.html?layout${dark}`);
      await page.getByRole('button', { name: '标注图片 1', exact: true }).click();
    } else {
      await page.goto(`/e2e/image-preview-annotation-harness.html?mode=remote${dark}`);
      await page.getByRole('button', { name: '放大查看：界面截图', exact: true }).click();
      await page.getByRole('button', { name: '标注', exact: true }).click();
    }
    const label = `${mode}-${fontSize === 20 ? 'dark-large-font' : 'light-default-font'}`;
    const editor = page.frameLocator('iframe[title="图片标注"]');
    const canvas = editor.locator('canvas');
    await expect(editor.locator('#done')).toBeEnabled();
    const original = await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL());
    await editor.getByRole('button', { name: '裁剪', exact: true }).click();
    await expect(editor.getByRole('button', { name: '放大图片', exact: true })).toBeDisabled();
    await editor.locator('[data-crop-handle="e"]').press('Shift+ArrowLeft');
    await page.screenshot({ path: info.outputPath(`${label}-crop.png`) });
    await editor.getByRole('button', { name: '完成裁剪', exact: true }).click();
    expect(await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL())).not.toBe(original);
    await editor.getByRole('button', { name: '撤销', exact: true }).click();
    expect(await canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL())).toBe(original);
    await verifyImageEditorLayout(page, info, label);
  });
}
