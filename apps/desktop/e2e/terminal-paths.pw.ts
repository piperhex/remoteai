import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mockDesktopFileActions } from './mock-desktop-file-actions';
import { clickTerminalLink } from './terminal-link-actions';
import type { TerminalEvent } from '../../../shared/terminal/types';

interface PathHarness {
  output: (text: string) => void;
  emit: (event: TerminalEvent) => void;
  calls: () => { mode: string; path?: string; directory?: string; action?: string }[];
}
declare global {
  interface Window { terminalPathHarness: PathHarness }
}
const directory = 'F:/projects/remoteai/apps/desktop/src-tauri/target/release/bundle/msi';
const installer = 'Remote AI_2.4.5_x64_en-US.msi';
const file = `${directory}/${installer}`;

async function verifyInstaller(page: Page, mode: string, info: TestInfo) {
  await page.getByRole('treeitem', { name: installer, exact: true }).click();
  const card = page.getByRole('region', { name: installer, exact: true });
  const open = card.getByRole('button', { name: '打开', exact: true });
  const more = card.getByRole('button', { name: /文件操作/ });
  const download = card.getByRole('button', { name: '下载', exact: true });
  await expect(card).toBeVisible();
  await page.screenshot({ path: info.outputPath(`${mode}-installer.png`), animations: 'disabled' });
  if (mode === 'local') {
    const target = { path: file, threadId: null };
    await expect(download).toHaveCount(0);
    await open.click();
    await expect(page.locator('body')).toHaveAttribute('data-file-action',
      JSON.stringify({ target, action: { type: 'open', application: 'default' } }));
    await more.click();
    const reveal = page.getByRole('menuitem', { name: '在文件管理器中显示' });
    await expect(reveal).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('local-installer-menu.png'), animations: 'disabled' });
    await reveal.click();
    await expect(page.locator('body')).toHaveAttribute('data-file-action',
      JSON.stringify({ target, action: { type: 'reveal' } }));
    return;
  }
  await expect(open).toHaveCount(0);
  await expect(more).toHaveCount(0);
  const saved = page.waitForEvent('download');
  await download.click();
  const result = await saved;
  expect(result.suggestedFilename()).toBe(installer);
  expect(await readFile((await result.path())!, 'utf8')).toBe('test MSI');
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode} opens the complete ConPTY build path during output and after exit`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 850 });
    if (mode !== 'web') await mockDesktopFileActions(page);
    await page.goto(`e2e/terminal-path-harness.html?mode=${mode}`);
    await page.getByRole('button', { name: '打开终端', exact: true }).click();
    await expect(page.locator('.xterm-screen:visible')).toBeVisible();
    await expect(page.getByRole('status')).toHaveCount(0);
    await page.evaluate(() => {
      const { emit, output } = window.terminalPathHarness;
      emit({ type: 'grid', size: { cols: 42, rows: 12 } });
      // At the bottom of the screen ConPTY revisits the last column and prints it again.
      output('building\r\n'.repeat(15) + '    Finished 2 bundles at:\r\n        F:\\projects\\remoteai\\apps\\desktop\\\r\n');
      output('\x1b[11;42H\\src-tauri\\target\\release\\bundle\\msi\\Remote\r\n\x1b[11;42He AI_2.4.5_x64_en-US.msi\r\n');
    });
    const region = page.locator('[role="tabpanel"]:visible').filter({ has: page.locator('.xterm-screen') });
    await expect(region).toContainText('AI_2.4.5_x64_en-US');
    await region.screenshot({ path: info.outputPath(`${mode}-build-live.png`) });
    await clickTerminalLink(page, 'AI_2.4.5_x64_en-US');
    await expect(page.locator('.pf-tree-heading:visible')).toContainText('msi');
    const paths = () => page.evaluate(() => window.terminalPathHarness.calls()
      .filter(call => call.path).map(call => call.path));
    expect(await paths()).toEqual([file.replaceAll('/', '\\')]);
    await closeFiles(page);
    await page.evaluate(() => window.terminalPathHarness.emit({ type: 'exit', code: 0 }));
    await expect(region.getByRole('status')).toBeVisible();
    await region.screenshot({ path: info.outputPath(`${mode}-build-exited.png`) });
    await clickTerminalLink(page, 'F:\\projects\\remoteai');
    expect(await paths()).toEqual(Array(2).fill(file.replaceAll('/', '\\')));
    await page.screenshot({ path: info.outputPath(`${mode}-build-directory.png`), animations: 'disabled' });
    await verifyInstaller(page, mode, info);
  });
}
const output = async (page: Page, text: string) => {
  await expect(page.locator('.xterm-screen:visible')).toBeVisible();
  await page.evaluate(text => window.terminalPathHarness.output(`\r\n${text}\r\n`), text);
};
const closeFiles = async (page: Page) => {
  const drawer = page.getByRole('dialog', { name: '文件浏览', exact: true });
  const close = drawer.getByRole('button', { name: '关闭', exact: true });
  if (await close.isVisible()) await close.click();
  else await page.getByRole('button', { name: '关闭详情抽屉' }).click();
};

for (const mode of ['local', 'remote', 'web']) for (const dark of [false, true]) {
  test(`${mode} ${dark ? 'dark narrow' : 'light'} file and folder navigation`, async ({ page }, info) => {
    await page.setViewportSize({ width: dark ? 850 : 1280, height: 850 });
    await page.goto(`e2e/terminal-path-harness.html?mode=${mode}${dark ? '&dark=1&font=20' : ''}`);
    await page.getByRole('button', { name: '打开终端', exact: true }).click();
    await output(page, `Info produce ${file.replaceAll('/', '\\')}`);
    await clickTerminalLink(page, dark ? 'F:\\projects\\remoteai' : 'Remote AI_2.4.5');
    await expect(page.locator('.pf-browser:visible')).toBeVisible();
    await expect(page.locator('.pf-tree-heading:visible')).toContainText('msi');
    await expect(page.locator('.pf-tree-row:visible').filter({ hasText: 'LICENSE' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.terminalPathHarness.calls().filter(call => call.path).length)).toBe(1);
    await page.screenshot({ path: info.outputPath(`${mode}-file-folder.png`), animations: 'disabled' });
    await closeFiles(page);
    await output(page, `Folder "${directory.replaceAll('/', '\\\\')}"`);
    await clickTerminalLink(page, 'F:\\\\projects\\\\remoteai');
    await expect(page.locator('.pf-browser:visible')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`${mode}-directory.png`), animations: 'disabled' });
    await closeFiles(page);
    await output(page, `${directory}/LICENSE`);
    await clickTerminalLink(page, 'F:/projects/remoteai');
    await expect(page.locator('.pf-browser:visible')).toBeVisible();
    await closeFiles(page);
    await output(page, 'F:/missing/file.txt');
    await clickTerminalLink(page, 'F:/missing/file.txt');
    await expect(page.getByRole('alert')).toContainText('无法读取文件夹');
    expect(await page.evaluate(() => window.terminalPathHarness.calls().filter(call => call.action)
      .every(call => call.action === 'metadata'))).toBe(true);
  });
}

test('mobile web taps wrapped paths and returns to the terminal', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto('e2e/terminal-path-harness.html?mode=web');
  await page.getByRole('button', { name: '打开终端', exact: true }).click();
  await output(page, file.replaceAll('/', '\\'));
  const row = page.locator('.xterm-rows:visible > div').filter({ hasText: 'F:\\projects' });
  await expect(row).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(animation =>
    animation.playState === 'running' && !(animation.effect as KeyframeEffect)?.target?.closest('.xterm')).length)).toBe(0);
  await page.screenshot({ path: info.outputPath('mobile-web-terminal-path.png'), animations: 'disabled' });
  const bounds = (await row.boundingBox())!;
  await page.touchscreen.tap(bounds.x + 40, bounds.y + bounds.height / 2);
  await expect(page.locator('.pf-browser:visible')).toBeVisible();
  await expect(page.locator('.pf-tree-heading:visible')).toContainText('msi');
  await page.screenshot({ path: info.outputPath('mobile-web-file-folder.png'), animations: 'disabled' });
  await verifyInstaller(page, 'mobile-web', info);
  await closeFiles(page);
  await expect(page.locator('.xterm-screen:visible')).toBeVisible();
  await context.close();
});
