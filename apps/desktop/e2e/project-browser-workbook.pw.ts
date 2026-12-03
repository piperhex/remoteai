import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { editorService } from '../../../scripts/project-editor-harness/client.mjs';

const fixture = resolve('e2e/fixtures/regional-sales.xlsx');
const name = '区域销售.xlsx';
const evidence = resolve('../../.codex-tmp/workbook-evidence');
const target = resolve('../../.codex-tmp/workbook-harness');

test.beforeAll(() => {
  execFileSync('cargo', ['build', '--target-dir', target, '--manifest-path', '../../scripts/project-editor-harness/Cargo.toml'],
    { windowsHide: true });
});

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  test(mode + ' opens, edits and saves workbooks with the production file service', async ({ page }) => {
    const cwd = mkdtempSync(test.info().outputPath('workbook-'));
    const path = resolve(cwd, name);
    copyFileSync(fixture, path);
    const service = editorService(resolve(target, 'debug/project-editor-harness'
      + (process.platform === 'win32' ? '.exe' : '')));
    await page.exposeBinding('projectEditorService', async (_, input) => {
      const reply = await service.request({ ...input, cwd, path });
      return { ...reply.data, path: input.path };
    });
    try {
      await page.addInitScript(() => localStorage.setItem('codex-switch.project-browser.auto-save', '0'));
      const mobile = mode === 'mobile';
      await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1360, height: 840 });
      await page.goto('/e2e/project-browser-harness.html?editorService&mode=' + mode + (mode === 'remote' ? '&dark' : ''));
      await page.waitForFunction(() => 'setPreviewFiles' in window);
      await page.evaluate(filename =>
        (window as unknown as { setPreviewFiles: (files: Record<string, string>) => void }).setPreviewFiles({ [filename]: '' }), name);
      if (mobile) await page.getByRole('button', { name: '打开工具', exact: true }).click();
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      await page.getByRole('treeitem', { name, exact: true }).click();
      await page.getByRole('button', { name: 'B2 186', exact: true }).click();
      const value = page.getByRole('textbox', { name: 'B2', exact: true });
      await value.fill('203');
      await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
      await page.screenshot({ path: resolve(evidence, mode + '-edit.png') });
      await page.getByRole('button', { name: '季度汇总', exact: true }).click();
      await expect(page.getByRole('table', { name: '季度汇总' })).toBeVisible();
      await page.getByRole('button', { name: '区域销售', exact: true }).click();
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.locator('.pf-status')).toContainText('已保存');
      await page.getByRole('button', { name: '重新加载文件' }).click();
      await page.getByRole('button', { name: 'B2 203', exact: true }).click();
      await expect(value).toHaveValue('203');
      await value.fill('220');
      const external = readFileSync(fixture);
      writeFileSync(path, external);
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.locator('.pf-file-panel [role=alert]')).toBeVisible();
      await expect(value).toHaveValue('220');
      expect(readFileSync(path).equals(external)).toBe(true);
      if (mode === 'remote') await page.screenshot({ path: resolve(evidence, 'remote-conflict.png') });
    } finally { service.close(); }
  });
}
