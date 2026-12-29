import { expect, type Locator, type Page } from '@playwright/test';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import type {} from './remote-gui-native-fixture';

export const selectedSkin = 'preset-rose-reverie';

export async function waitForSkinPreviews(viewport: Locator) {
  await expect.poll(() => viewport.evaluate(async node => {
    const bounds = node.getBoundingClientRect();
    const visible = [...node.querySelectorAll('article')].filter(card => {
      const rect = card.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
    const previews = visible.map(card => card.querySelector<HTMLElement>('[style*="background-image"]'));
    if (!visible.length || previews.some(preview => !preview)) return false;
    await Promise.all(previews.map(async preview => {
      const image = new Image();
      image.src = preview!.style.backgroundImage.slice(5, -2);
      await image.decode();
    }));
    return true;
  })).toBe(true);
}

type Capture = (name: string) => Promise<unknown>;

async function checkOfflineSkinLabels(page: Page, capture: Capture, mode: 'remote' | 'local') {
  await page.context().setOffline(true);
  try {
    for (const language of ['en', 'ja', 'ru', 'zh']) {
      await page.evaluate(locale => window.remoteGuiFixture.emitLanguage(locale), language);
      const copy = (key: string) => testText(key, {}, language);
      const theme = copy('client.configLabels.theme');
      const skin = copy('client.workspaceSettings.skinTab');
      await expect(page.getByRole('tab', { name: theme, exact: true })).toHaveCount(1);
      await expect(page.getByRole('tab', { name: skin, exact: true })).toHaveAttribute('aria-selected', 'true');
      const panel = page.getByRole('tabpanel', { name: skin, exact: true });
      await expect(panel).toContainText(copy('client.workspaceSettings.skinScope'));
      const search = panel.getByPlaceholder(copy('client.workspaceSettings.searchThemes'));
      await expect(search).toHaveValue(selectedSkin);
      const name = new RegExp(copy('client.chat.refresh').split('').join('\\s*'));
      const refresh = panel.getByRole('button', { name });
      const field = (await search.boundingBox())!;
      const button = (await refresh.boundingBox())!;
      expect(Math.abs(field.y + field.height / 2 - button.y - button.height / 2)).toBeLessThan(2);
      expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (language !== 'zh') await capture(`${mode}-skin-${language}`);
    }
  } finally { await page.context().setOffline(false); }
}

export async function checkSkinGallery(dialog: Locator, capture: Capture, mode: 'remote' | 'local') {
  const page = dialog.page();
  const tab = dialog.getByRole('tab', { name: '皮肤', exact: true });
  await tab.click();
  await expect(tab).toBeInViewport({ ratio: 0.98 });
  const panel = dialog.getByRole('tabpanel', { name: '皮肤', exact: true });
  const viewport = panel.locator(':scope > div');
  const cards = panel.getByRole('article');
  await waitForSkinPreviews(viewport);
  const height = await viewport.evaluate(node => {
    const right = node.getBoundingClientRect().right;
    const panelRight = node.parentElement!.getBoundingClientRect().right;
    return { page: node.scrollHeight, visible: node.clientHeight, gap: panelRight - right,
      track: getComputedStyle(node, '::-webkit-scrollbar').width, color: getComputedStyle(node).scrollbarColor };
  });
  expect(height.page).toBeGreaterThan(height.visible);
  expect(height.gap).toBe(0);
  expect(height.track).toBe('8px');
  expect(height.color).toBe('auto');
  await capture(mode + '-gallery');
  await viewport.hover();
  await page.mouse.wheel(0, height.page);
  await expect(cards.last()).toBeInViewport();
  await waitForSkinPreviews(viewport);
  await capture(mode + '-last');
  await page.mouse.wheel(0, -height.page);
  const search = panel.getByPlaceholder('搜索皮肤');
  await search.fill(selectedSkin);
  await expect(cards).toHaveCount(1);
  await expect.poll(() => viewport.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  if (mode === 'remote') await cards.getByRole('button').click();
  await expect(cards.getByRole('button', { name: '已应用' })).toBeDisabled();
  if (mode === 'remote') await panel.getByRole('slider').press('ArrowLeft');
  await expect(panel.getByText('75%', { exact: true })).toHaveCSS('white-space', 'nowrap');
  await search.focus();
  await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await capture(mode + '-skin');
  if (page.viewportSize()!.width === 960) await checkOfflineSkinLabels(page, capture, mode);
}
