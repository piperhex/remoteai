import { test } from '@playwright/test';
import { verifyImageEditorLayout } from '../../../shared/testing/imageEditorLayout.mts';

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
    await verifyImageEditorLayout(page, info, `${mode}-${fontSize === 20 ? 'dark-large-font' : 'light-default-font'}`);
  });
}
