import { test, expect } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { editorService } from '../../../scripts/project-editor-harness/client.mjs';
import type { ProjectBrowserRequest } from '../../../shared/project-browser/protocol';

const evidence = resolve('../../.codex-tmp/project-file-search');
const filename = 'Remote AI_2.4.5_x64_en-US.msi';
let project: string;

test.beforeAll(() => {
  test.setTimeout(180_000);
  execFileSync('cargo', ['build', '--release', '--manifest-path',
    resolve('../../scripts/project-file-search-harness/Cargo.toml')], { windowsHide: true, timeout: 120_000 });
  mkdirSync(evidence, { recursive: true });
  project = mkdtempSync(resolve(tmpdir(), 'remoteai-search-')).replaceAll('\\', '/');
  // Exceed one scan page before the walker can reach the nested build directory.
  for (let index = 0; index < 40_001; index += 1) writeFileSync(`${project}/file-${index}.txt`, '');
  const build = `${project}/apps/desktop/src-tauri/target/release/bundle/msi`;
  mkdirSync(build, { recursive: true });
  writeFileSync(`${build}/${filename}`, 'installer fixture');
});

test.afterAll(() => {
  if (!project) return;
  const directory = resolve(project);
  if (dirname(directory) !== resolve(tmpdir()) || !basename(directory).startsWith('remoteai-search-')) {
    throw new Error('Unexpected search fixture directory');
  }
  rmSync(directory, { recursive: true, force: true });
});

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode}: finds new build output across search continuation pages`, async ({ page }) => {
    const executable = resolve('../../scripts/project-file-search-harness/target/release',
      `project-file-search-harness${process.platform === 'win32' ? '.exe' : ''}`);
    const service = editorService(executable);
    const requests: ProjectBrowserRequest[] = [];
    await page.exposeBinding('projectFileSearchService', async (_, request: ProjectBrowserRequest) => {
      requests.push(request);
      return (await service.request(request)).data;
    });
    try {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(`/e2e/project-browser-harness.html?mode=${mode}&fileSearchService`
        + `&cwd=${encodeURIComponent(project)}`);
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      const search = page.getByRole('searchbox', { name: '搜索文件或文件夹' });
      await search.fill(filename);
      const result = page.getByRole('treeitem', { name: filename, exact: true });
      await expect(result).toBeVisible();
      await expect(result).toContainText(`apps/desktop/src-tauri/target/release/bundle/msi/${filename}`);
      await expect(page.getByRole('tree')).toHaveAttribute('aria-busy', 'false');
      expect(requests.some(request => 'searchCursor' in request && !!request.searchCursor)).toBe(true);
      await page.screenshot({ path: `${evidence}/${mode}-wide-light-found.png`, animations: 'disabled' });

      await page.setViewportSize({ width: 900, height: 760 });
      const newBuild = `Remote AI_new_${mode}_build.msi`;
      await search.fill(newBuild);
      await expect(page.getByText('未找到匹配的文件或文件夹', { exact: true })).toBeVisible();
      writeFileSync(`${project}/${newBuild}`, 'new installer');
      await page.getByRole('button', { name: '刷新文件树', exact: true }).click();
      await expect(page.getByRole('treeitem', { name: newBuild, exact: true })).toBeVisible();
      await expect(page.getByRole('tree')).toHaveAttribute('aria-busy', 'false');
      await page.screenshot({ path: `${evidence}/${mode}-narrow-light-refreshed.png`, animations: 'disabled' });
    } finally { service.close(); }
  });
}
