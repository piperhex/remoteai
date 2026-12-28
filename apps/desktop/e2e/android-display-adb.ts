import { expect, type Locator, type Page } from '@playwright/test';
import type { HostState } from '../../../shared/android-display/protocol';
import { capture, selectors } from './android-display-checks';

export async function checkAdbRetry(page: Page, state: HostState, shot: ReturnType<typeof capture>) {
  const { button, panel } = selectors(page);
  for (const [error, message] of [['downloadFailed', '网络连接'], ['installFailed', '写入权限']] as const) {
    await button('一键安装 ADB').click();
    await expect.poll(() => state.adbInstall).toBe('downloading');
    await expect(button('正在下载 ADB…')).toBeDisabled();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    if (error === 'installFailed') {
      state.adbInstall = 'installing';
      await expect(button('正在安装 ADB…')).toBeDisabled();
    }
    state.adbInstall = error;
    await expect(panel.getByRole('alert')).toContainText(message, { timeout: 10_000 });
    await expect(button('一键安装 ADB')).toBeEnabled();
    await shot('adb-' + error);
  }
}

// The only network work for setup belongs to the selected host. All viewer copy must already be available.
export async function checkAdbLanguages(page: Page, shot: ReturnType<typeof capture>) {
  const context = page.context();
  await context.setOffline(true);
  try {
    for (const [lang, action] of [
      ['en', 'Install ADB'], ['ja', 'ADB をインストール'], ['ru', 'Установить ADB'],
      ['unknown', '一键安装 ADB'], ['zh', '一键安装 ADB'],
    ]) {
      await page.evaluate(language => {
        const key = 'codex-switch.web.language.v1';
        localStorage.setItem(key, language);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: language }));
      }, lang);
      const button = page.getByRole('button', { name: action, exact: true });
      await expect(button).toBeEnabled();
      await expect(page.locator('body')).not.toContainText('client.androidDisplay.');
      await expect(page.getByRole('link', { name: /Android SDK/ })).toBeVisible();
      if (lang !== 'zh' && lang !== 'unknown') await shot('adb-' + lang);
    }
  } finally { await context.setOffline(false); }
}

function track(view: Locator) {
  return view.evaluate((node: HTMLElement) => ({
    spare: node.scrollHeight - node.clientHeight,
    right: node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right,
    width: node.offsetWidth - node.clientWidth,
    horizontal: node.scrollWidth - node.clientWidth,
    minimum: getComputedStyle(node, '::-webkit-scrollbar-thumb').minHeight,
  }));
}

export async function checkAdbLayout(page: Page, shot: ReturnType<typeof capture>) {
  const { panel, button } = selectors(page);
  const viewport = page.viewportSize()!;
  const terms = panel.getByRole('link', { name: /Android SDK 许可协议/ });
  const view = terms.locator('../..');
  const install = button('一键安装 ADB');
  expect(await install.evaluate(node => getComputedStyle(node).caretColor)).toBe('rgba(0, 0, 0, 0)');
  expect(await track(view)).toMatchObject({ spare: 0, width: 0, horizontal: 0, right: 0 });
  await page.setViewportSize({ ...viewport, height: 240 });
  try {
    await expect.poll(async () => (await track(view)).spare).toBeGreaterThan(0);
    expect(await track(view)).toMatchObject({ width: 8, horizontal: 0, right: 0, minimum: '36px' });
    await view.hover();
    await page.mouse.wheel(0, 800);
    await expect.poll(() => view.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
    await expect(terms).toBeInViewport();
    await shot('adb-short');
  } finally { await page.setViewportSize(viewport); }
}
