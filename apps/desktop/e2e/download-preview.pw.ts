import { expect, test, type Page } from '@playwright/test';
import { samplePdf } from './preview-samples';
import type {} from './browser-downloads-harness';

const fixture = '/e2e/browser-downloads-harness.html';
const saved = '会议纪要.md';
const pdf = '项目报告.PDF';
const screenshotDir = '../../.codex-tmp/pdf-open';
const row = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
const open = (page: Page, name: string) => row(page, name).getByRole('button', { name: '打开', exact: true });
const active = (page: Page) => page.locator('.pm-browser-page:not([hidden])');

async function checkReader(page: Page, minimumWidth = 500) {
  await expect(active(page).locator('.file-pdf-page[data-pdf-page="1"] canvas')).toBeInViewport();
  const viewer = active(page).locator('.file-pdf-preview');
  await expect.poll(() => viewer.evaluate((host, min) => {
    const button = host.querySelector('.file-pdf-download')!.getBoundingClientRect();
    const bounds = host.getBoundingClientRect();
    return bounds.height > 300 && bounds.width >= min && bounds.right - button.right < 16
      && button.top - bounds.top < 16;
  }, minimumWidth)).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
});

async function addFiles(page: Page) {
  await page.evaluate(async ({ saved, pdf, data }) => {
    await window.clearBrowserDownloadFixture();
    await window.browserFiles.add('archive.zip', 'YQ==', 'application/zip');
    await window.browserFiles.add(pdf, data, 'application/pdf');
    await window.browserFiles.add(saved, btoa('# Meeting notes'), 'text/markdown');
  }, { saved, pdf, data: samplePdf().toString('base64') });
}

for (const mode of ['local', 'remote', 'web']) for (const dark of [false, true]) {
  const scenario = `${mode}-${dark ? 'dark-20' : 'light'}`;
  test(`${scenario} saved files open in the built-in browser without a connection`, async ({ page }) => {
    await page.setViewportSize({ width: dark ? 1024 : 1440, height: dark ? 820 : 900 });
    await page.goto(`${fixture}?downloads&mode=${mode}${dark ? '&dark&font=20' : ''}`);
    await addFiles(page);
    await expect(open(page, 'archive.zip')).not.toHaveAttribute('aria-haspopup', 'menu');
    await open(page, saved).click();
    const internal = page.getByRole('menuitem', { name: '在内置浏览器中打开', exact: true });
    const external = page.getByRole('menuitem', { name: mode === 'web' ? '在浏览器中打开' : '用外部应用打开' });
    await expect(internal).toBeVisible();
    await expect(external).toBeVisible();
    await expect(page.getByRole('menuitem')).toHaveCount(2);
    await expect(page.locator('.dw-task-menu:visible')).toHaveCSS('opacity', '1');
    await internal.hover();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `${screenshotDir}/${scenario}-open.png`, animations: 'disabled' });
    await internal.click();
    await expect(active(page).getByRole('heading', { name: 'Meeting notes' })).toBeVisible();
    await page.getByRole('button', { name: '下载管理', exact: true }).click();
    await row(page, pdf).getByRole('button', { name: '打开方式' }).click();
    await expect(external).toBeVisible();
    await page.keyboard.press('Escape');
    await open(page, pdf).click();
    await checkReader(page);
    await expect(active(page).locator('.file-pdf-download')).toBeDisabled();
    expect(await page.evaluate(() => window.browserFiles.list())).toHaveLength(3);
    expect(page.context().pages()).toHaveLength(1);
    await page.screenshot({ path: `${screenshotDir}/${scenario}-reopen.png`, animations: 'disabled' });
    if (mode === 'web') {
      await page.getByRole('button', { name: '下载管理', exact: true }).click();
      await open(page, saved).click();
      const [tab] = await Promise.all([page.waitForEvent('popup'), external.click()]);
      await expect(tab.locator('pre')).toHaveText('# Meeting notes');
      await tab.close();
    }
  });
}

test('a website PDF or transient blob opens before publishing any download', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const bytes = samplePdf().toString('base64');
  await page.route('**/pdf-fixture', route => route.fulfill({ contentType: 'text/html', body:
    `<a href="/project.PDF?token=fixture">PDF</a><button onclick="openBlob()">Blob</button>
    <script>function openBlob(){
      const a=document.createElement('a'); a.download='preview.pdf';
      a.href=URL.createObjectURL(new Blob([Uint8Array.from(atob('${bytes}'), c=>c.charCodeAt(0))],
        {type:'application/pdf'}));a.click();URL.revokeObjectURL(a.href);
    }</script>` }));
  await page.route('**/project.PDF?token=fixture', route => route.fulfill({
    contentType: 'application/pdf', body: samplePdf(),
  }));
  await page.goto(`${fixture}?mode=web`);
  await page.evaluate(() => window.clearBrowserDownloadFixture());
  const address = page.getByLabel('页面地址', { exact: true });
  await address.fill(new URL('/pdf-fixture', page.url()).href);
  await address.press('Enter');
  for (const [link, name] of [['PDF', 'project.PDF'], ['Blob', 'preview.pdf']]) {
    await active(page).frameLocator('iframe').getByText(link, { exact: true }).click();
    await checkReader(page);
    const button = active(page).locator('.file-pdf-download');
    await expect(button).toBeEnabled();
    expect(await page.evaluate(() => window.browserFiles.list())).toHaveLength(0);
    await button.click();
    await expect(button).toHaveAccessibleName('已加入下载管理。');
    await expect(button).toBeDisabled();
    const files = await page.evaluate(() => window.browserFiles.list());
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe(name);
    expect(await page.evaluate(id => window.browserFiles.read(id), files[0].id)).toBe(bytes);
    await page.getByRole('button', { name: `关闭 ${name}`, exact: true }).click();
    await page.getByRole('button', { name: '下载管理', exact: true }).click();
    await row(page, name).getByRole('button', { name: /^文件操作/ }).click();
    await expect(page.getByRole('menuitem', { name: '删除' })).toBeVisible();
    const copy = page.getByRole('menuitem', { name: '复制链接' });
    if (link === 'Blob') await expect(copy).toHaveCount(0);
    else {
      await copy.click();
      expect(await page.evaluate(() => navigator.clipboard.readText()))
        .toBe(new URL('/project.PDF?token=fixture', page.url()).href);
      await page.evaluate(() => window.clearBrowserDownloadFixture());
      await page.getByRole('button', { name: '浏览器', exact: true }).click();
    }
  }
});

test('a PDF that cannot be rendered still offers a single manual download', async ({ page }) => {
  await page.route('**/broken-fixture', route => route.fulfill({ contentType: 'text/html',
    body: '<a href="/protected.pdf">Protected PDF</a>' }));
  await page.route('**/protected.pdf', route => route.fulfill({ contentType: 'application/pdf', body: 'invalid' }));
  await page.goto(`${fixture}?mode=web`);
  await page.evaluate(() => window.clearBrowserDownloadFixture());
  const address = page.getByLabel('页面地址', { exact: true });
  await address.fill(new URL('/broken-fixture', page.url()).href);
  await address.press('Enter');
  await active(page).frameLocator('iframe').getByText('Protected PDF').click();
  const button = active(page).getByRole('button', { name: '下载：protected.pdf' });
  await expect(button).toBeVisible();
  await expect(active(page).getByText(/无法打开此 PDF/)).toBeVisible();
  expect(await page.evaluate(() => window.browserFiles.list())).toHaveLength(0);
  await page.screenshot({ path: `${screenshotDir}/web-pdf-unavailable.png` });
  await button.click();
  await expect(active(page).locator('.file-pdf-download')).toHaveAccessibleName('已加入下载管理。');
  const [file] = await page.evaluate(() => window.browserFiles.list());
  const content = await page.evaluate(id => window.browserFiles.read(id), file.id);
  expect(content).toBe(Buffer.from('invalid').toString('base64'));
});

test.describe('mobile web', () => {
  test.use({ hasTouch: true });
  for (const font of [14, 18]) {
    test(`phone font ${font} opens a saved PDF directly while retaining the open menu`, async ({ page }) => {
      const prefix = `${screenshotDir}/mobile-web-${font}`;
      await page.setViewportSize({ width: 393, height: 850 });
      await page.route('**/phone-page', route => route.fulfill({ contentType: 'text/html',
        body: '<a style="display:block;padding:24px" href="/Report.pdf">PDF</a>' }));
      await page.route('**/Report.pdf', route => route.fulfill({ contentType: 'application/pdf', body: samplePdf() }));
      await page.goto(`${fixture}?mode=web&font=${font}${font === 18 ? '&dark' : ''}`);
      await page.evaluate(() => window.clearBrowserDownloadFixture());
      const address = page.getByLabel('页面地址', { exact: true });
      await address.fill(new URL('/phone-page', page.url()).href);
      await address.press('Enter');
      await active(page).frameLocator('iframe').getByText('PDF', { exact: true }).tap();
      await checkReader(page, 340);
      expect(await page.evaluate(() => window.browserFiles.list())).toHaveLength(0);
      await page.screenshot({ path: prefix + '-preview.png' });
      const download = active(page).locator('.file-pdf-download');
      await download.tap();
      await expect(download).toHaveAccessibleName('已加入下载管理。');
      await expect(page.locator('.ant-message-notice, .download-flight')).toHaveCount(0);
      await page.screenshot({ path: prefix + '-saved.png' });
      await page.getByRole('button', { name: '下载管理', exact: true }).tap();
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.getByRole('button', { name: '复制链接' }).tap();
      await expect(page.getByText('已复制链接', { exact: true })).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(new URL('/Report.pdf', page.url()).href);
      await page.screenshot({ path: prefix + '-link.png', animations: 'disabled', caret: 'initial' });
      const choices = page.getByRole('button', { name: '打开方式', exact: true });
      await choices.tap();
      const menu = page.getByRole('menuitem', { name: '在内置浏览器中打开' });
      await expect(menu).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('menuitem', { name: '在浏览器中打开' })).toBeVisible();
      await menu.hover();
      const colors = await menu.evaluate(element => ({
        text: getComputedStyle(element).color, surface: getComputedStyle(element.closest('ul')!).backgroundColor,
      }));
      const brightness = (color: string) => color.match(/\d+/g)!.slice(0, 3).reduce((sum, n) => sum + Number(n), 0);
      expect((font === 18 ? 1 : -1) * (brightness(colors.text) - brightness(colors.surface))).toBeGreaterThan(320);
      await page.screenshot({ path: prefix + '-open.png', animations: 'disabled' });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '打开', exact: true }).tap();
      await checkReader(page, 340);
      await expect(active(page).locator('.file-pdf-download')).toBeDisabled();
      expect(await page.evaluate(() => window.browserFiles.list())).toHaveLength(1);
      await page.screenshot({ path: prefix + '-pdf.png' });
    });
  }
});
