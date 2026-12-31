import { expect, type FileChooser, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { cloudStorage, enterDiscovery, preferences, startDesktop, startWeb } from './mind-map-support';

export const launchOptions = testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
});
const output = process.env.PRESENTATION_SCREENSHOTS ?? '../../.codex-tmp/presentations/discovery';
export const sample = 'e2e/fixtures/milestones.pptx';
export const modes = ['local', 'remote', 'web', 'phone'] as const;
export const startupTimeout = 50_000;
export type Mode = typeof modes[number];
export type View = Awaited<ReturnType<typeof start>>;

type Upload = Parameters<FileChooser['setFiles']>[0];
interface Options { dark?: boolean; large?: boolean; captureEntry?: boolean }

async function choose(page: Page, button: Locator, files: Upload) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await picker.setFiles(files);
}

export async function start(page: Page, mode: Mode, options: Options = {}) {
  const { large = false, dark = large } = options;
  const desktop = mode === 'local' || mode === 'remote';
  const phone = mode === 'phone';
  if (large && !phone) await page.setViewportSize({ width: 1050, height: 810 });
  await preferences(page, large ? 18 : 14, dark);
  if (desktop) await startDesktop(page, cloudStorage(), () => ({}));
  else await startWeb(page);
  await enterDiscovery(page, mode);
  const entry = page.getByRole('button', { name: phone ? 'PPT' : 'PPT 演示文稿', exact: true });
  await entry.scrollIntoViewIfNeeded();
  const label = [mode, dark ? 'dark' : 'light', large ? 18 : 14].join('-');
  const capture = async (state: string) => {
    await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
    const path = join(output, label + '-' + state + '.png');
    await page.screenshot({ path, animations: 'disabled', caret: 'initial' });
  };
  if (options.captureEntry) await capture('discovery');
  await entry.click();
  const library = page.locator('.library-page.presentations-page');
  const list = library.locator('.presentations-library');
  const open = list.getByRole('button', { name: '导入演示文稿' });
  const search = list.getByRole('searchbox', { name: '搜索演示文稿' });
  await expect(open).toBeEnabled();
  await expect(open).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const defaults = desktop ? 12 : 14;
  const size = await open.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
  if (large) expect(size).toBeGreaterThan(defaults);
  else expect(size).toBe(defaults);
  const scale = await page.evaluate(() => Number(document.documentElement.style.getPropertyValue('--app-font-scale')));
  expect(scale).toBeCloseTo(large ? 18 / 14 : 1, 3);
  await expect(list.getByRole('heading')).toHaveText('PPT 演示文稿');
  await expect(library.locator('.presentations-welcome')).toBeVisible();
  if (options.captureEntry) await capture('welcome');
  const host = library.locator('.presentation-page');
  const back = phone ? host.locator('.presentation-bar button').first()
    : host.getByRole('button', { name: '关闭文件' });
  return {
    capture, entry, host, open, list, search, library, back, phone, frame: host.frameLocator('iframe'),
    save: host.locator('.presentation-save'), filename: host.getByRole('textbox', { name: '文件名' }),
    leave: list.getByRole('button', { name: '返回发现' }), create: list.locator('.notes-add'),
    importFile: (file: Upload) => choose(page, open, file),
  };
}
