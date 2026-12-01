import { test } from '@playwright/test';
import { verifyImageEditorText } from '../../../shared/testing/imageEditorText.mts';

for (const mode of ['local', 'remote']) for (const dark of [false, true]) {
  test(`${mode}: inline text can be edited, moved and undone (${dark ? 'dark' : 'light'})`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    if (dark) await page.addInitScript(() => localStorage.setItem('codex-switch:global-font-size', '20'));
    if (mode === 'local') {
      await page.goto(`/e2e/image-attachments-harness.html?layout${dark ? '&dark' : ''}`);
      await page.getByRole('button', { name: '标注图片 1', exact: true }).click();
    } else {
      await page.goto(`/e2e/image-preview-annotation-harness.html?mode=remote${dark ? '&dark' : ''}`);
      await page.getByRole('button', { name: '放大查看：界面截图', exact: true }).click();
      await page.getByRole('button', { name: '标注', exact: true }).click();
    }
    await verifyImageEditorText(page, info, `${mode}-${dark ? 'dark-large-font' : 'light-default-font'}`);
  });
}
