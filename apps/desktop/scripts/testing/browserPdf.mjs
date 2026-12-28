import { readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { samplePdf } from '../../e2e/preview-samples.ts';

const bytes = samplePdf();
const output = new URL('../../../../.codex-tmp/pdf-open/', import.meta.url);
const cached = async () => (await readdir(tmpdir())).filter(name => name.startsWith('remoteai-pdf-')).sort();
const list = page => page.evaluate(() => window.browserFiles.list());
const canvas = '.pm-browser-page:not([hidden]) .file-pdf-page[data-pdf-page="1"] canvas';

export function serve(request, response) {
  if (request.url === '/attachment') {
    response.writeHead(200, { 'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="Example.PDF"', 'Content-Length': bytes.length });
    response.end(bytes);
    return true;
  }
  if (request.url !== '/') return false;
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><a href="/attachment">PDF attachment</a>
    <a href="data:application/pdf;base64,${bytes.toString('base64')}" download="Report.pdf">PDF data</a>`);
  return true;
}

async function verifyAttachment({ child, page, expect, scenario, verifyCopy }) {
  const before = await cached();
  await child.getByText('PDF attachment').click();
  await expect(page.getByRole('button', { name: '保留', exact: true })).toBeVisible();
  expect(await list(page)).toHaveLength(0);
  await page.getByRole('button', { name: '保留', exact: true }).click();
  await expect(page.locator(canvas)).toBeInViewport();
  await expect.poll(cached).toHaveLength(before.length + 1);
  expect(await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('browser_downloads'))).toHaveLength(0);
  expect(await list(page)).toHaveLength(0);
  const download = page.locator('.pm-browser-page:not([hidden]) .file-pdf-download');
  await download.click();
  await expect(download).toHaveAccessibleName('已加入下载管理。');
  await page.getByRole('button', { name: '关闭 Example.PDF', exact: true }).click();
  await expect.poll(cached).toEqual(before);
  await page.getByRole('button', { name: '下载管理', exact: true }).click();
  const row = page.getByRole('article', { name: 'Example.PDF', exact: true });
  await verifyCopy(page, row, scenario, { state: 'pdf', expected: new URL('/attachment', child.url()).href });
  await row.getByRole('button', { name: '文件操作：Example.PDF' }).click();
  await page.getByRole('menuitem', { name: '删除' }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: '浏览器', exact: true }).click();
}

async function verifyPdf({ child, page, expect, scenario, verifyNoLink }) {
  const before = await cached();
  await child.getByText('PDF data').click();
  await expect(page.locator(canvas)).toBeInViewport();
  const button = page.locator('.pm-browser-page:not([hidden]) .file-pdf-download');
  await expect(button).toBeEnabled();
  expect(await list(page)).toHaveLength(0);
  await page.screenshot({ path: fileURLToPath(new URL(`windows-${scenario}-preview.png`, output)) });
  await button.evaluate(element => { element.click(); element.click(); });
  await expect(button).toHaveAccessibleName('已加入下载管理。');
  const tasks = await list(page);
  expect(tasks).toHaveLength(1);
  expect(tasks[0].name).toBe('Report.pdf');
  const id = tasks[0].id.replace(/^browser-/, '');
  const record = join(process.env.APPDATA, 'dev.codex.switch.browser-downloads',
    'browser-download-records', id + '.json');
  const path = JSON.parse(await readFile(record, 'utf8'));
  await page.getByRole('button', { name: '关闭 Report.pdf', exact: true }).click();
  await expect.poll(cached).toEqual(before);
  expect(await readFile(path)).toEqual(bytes);
  await page.getByRole('button', { name: '下载管理', exact: true }).click();
  const row = page.getByRole('article', { name: 'Report.pdf', exact: true });
  await expect(row.locator('.dw-source')).toContainText('内置浏览器');
  await verifyNoLink(page, row);
  await row.getByRole('button', { name: '打开', exact: true }).click();
  await expect(page.locator(canvas)).toBeInViewport();
  await expect(button).toBeDisabled();
  await page.getByRole('button', { name: '关闭 Report.pdf', exact: true }).click();
}

async function verifySaved({ page, scenario, expect }) {
  const name = '项目纪要.md';
  await page.evaluate(name => window.browserFiles.add(name, btoa('# Project notes'), 'text/markdown'), name);
  await page.getByRole('button', { name: '下载管理', exact: true }).click();
  const row = page.getByRole('article', { name, exact: true });
  await row.getByRole('button', { name: '打开', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '用外部应用打开' })).toBeVisible();
  const preview = page.getByRole('menuitem', { name: '在内置浏览器中打开' });
  await expect(page.locator('.ant-message-notice')).toHaveCount(0);
  await preview.hover();
  await page.screenshot({ path: fileURLToPath(new URL(`windows-${scenario}-open.png`, output)) });
  await preview.click();
  await expect(page.getByRole('heading', { name: 'Project notes' })).toBeVisible();
  expect(await list(page)).toHaveLength(2);
  await page.getByRole('button', { name: '关闭 ' + name, exact: true }).click();
}

export async function verify(context) {
  try {
    await verifyAttachment(context);
    await verifyPdf(context);
    await verifySaved(context);
  } catch (error) {
    await context.page.screenshot({ path: fileURLToPath(new URL('windows-failed.png', output)) });
    throw error;
  }
}
