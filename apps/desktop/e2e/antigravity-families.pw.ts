import { existsSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { localBackend } from './cli-gui-support';
import { savedVariant } from './antigravity-models';
import { sliderProvider } from './antigravity-slider-provider';

// The host and shared picker ship in separate repositories. Verify both compatible pins.
const grouped = existsSync(new URL('../../../shared/conversation/AntigravityPicker.tsx', import.meta.url));

async function openPicker(page: Page, mode: string, options = '') {
  await localBackend(page);
  const saved = await savedVariant(page);
  await page.route('**/__codex_switch__/api/invoke', route => {
    if (route.request().postDataJSON().command !== 'list_providers') return route.fallback();
    return route.fulfill({ json: { ok: true, result: [sliderProvider()] } });
  });
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&antigravitySlider&saved&inheritedAccess${options}`,
    { waitUntil: 'domcontentloaded' });
  const trigger = page.getByRole('button', { name: /^模型与推理强度/ });
  await expect(trigger).toContainText('Gemini 3.1 Pro低', { timeout: 30_000 });
  await trigger.click();
  return saved;
}

test('remote: the portaled model menu and effort panel follow the desktop dark theme', async ({ page }) => {
  await page.setViewportSize({ width: 970, height: 850 });
  await openPicker(page, 'remote', '&dark&large');
  const panel = page.getByRole('dialog', { name: '模型与推理强度' });
  await expect(panel).toBeVisible();
  const theme = await page.evaluate(() => {
    const sample = document.createElement('div');
    sample.style.cssText = 'background:var(--panel);color:var(--ink);border:1px solid var(--line)';
    document.body.append(sample);
    const { backgroundColor, color, borderTopColor } = getComputedStyle(sample);
    sample.remove();
    return { backgroundColor, color, borderTopColor };
  });
  await expect(panel).toHaveCSS('background-color', theme.backgroundColor);
  await expect(panel).toHaveCSS('border-top-color', theme.borderTopColor);
  await panel.getByRole('button', { name: '选择模型', exact: true }).click();
  await expect(panel).toHaveCSS('background-color', theme.backgroundColor);
  await expect(panel.getByRole('menuitemradio', { name: 'Claude Opus 5.5' })).toHaveCSS('color', theme.color);
  const search = panel.getByRole('textbox', { name: '搜索模型' });
  await search.fill('claude-opus');
  await expect(panel.getByRole('menuitemradio')).toHaveCount(1);
});

test('remote: keep version labels on a single row at the maximum font size', async ({ page }) => {
  test.skip(!grouped, 'Older shared revisions list individual models.');
  await page.setViewportSize({ width: 970, height: 790 });
  await openPicker(page, 'remote', '&dark&maximum');
  await page.getByRole('button', { name: '选择模型', exact: true }).click();
  await page.getByRole('menuitemradio', { name: /Hydrogen/ }).click();
  const tiered = page.getByRole('button', { name: 'Tiered', exact: true });
  await tiered.click();
  await expect(tiered).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => document.fonts.ready);
  const panel = page.getByRole('dialog', { name: '模型与推理强度' });
  const buttons = panel.getByRole('button', { name: /^(默认|Sonar|Tiered)$/ });
  await expect(buttons).toHaveCount(3);
  const labels = await buttons.evaluateAll(nodes => nodes.map(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return { top: node.getBoundingClientRect().top, lines: range.getClientRects().length };
  }));
  expect(labels.every(label => label.top === labels[0].top && label.lines === 1)).toBe(true);
});

for (const mode of ['remote', 'web']) {
  test(`${mode}: group managed versions and preserve real IDs`, async ({ page }, info) => {
    const saved = await openPicker(page, mode);
    const slider = page.getByRole('slider', { name: '推理强度' });
    const choose = page.getByRole('button', { name: '选择模型', exact: true });
    await choose.click();
    const hydrogen = page.getByRole('menuitemradio', { name: /Hydrogen/ });
    if (!grouped) {
      await expect(hydrogen).toHaveCount(3);
      await page.getByRole('menuitemradio', { name: 'Gemini 4 Hydrogen Tiered' }).click();
      await expect(slider).toHaveAttribute('max', '1');
      await expect.poll(() => saved().model).toBe('gemini-4-hydrogen-tiered');
      return;
    }
    await expect(hydrogen).toHaveCount(1);
    await expect(page.getByRole('menuitemradio', { name: 'Gemini 3.8 Flash Tiered' })).toBeVisible();
    await page.screenshot({ path: info.outputPath(mode + '-families.png'), animations: 'disabled' });
    await hydrogen.click();
    await expect(slider).toHaveAttribute('max', '3');
    await page.getByRole('button', { name: 'Tiered', exact: true }).click();
    await expect(slider).toHaveAttribute('max', '1');
    await slider.press('ArrowRight');
    await expect.poll(saved).toMatchObject({ model: 'gemini-4-hydrogen-tiered', effort: 'xhigh' });
    await page.screenshot({ path: info.outputPath(mode + '-versions.png'), animations: 'disabled' });
    await choose.click();
    await page.getByRole('textbox', { name: '搜索模型' }).fill('gemini-4-hydrogen-sonar');
    await hydrogen.click();
    await expect.poll(() => saved().model).toBe('gemini-4-hydrogen-sonar');
    await choose.click();
    await page.getByRole('button', { name: 'Gemini 2.x' }).click();
    await page.getByRole('menuitemradio', { name: 'Gemini 2.5 Flash' }).click();
    await choose.click();
    await hydrogen.click();
    await expect.poll(() => saved().model).toBe('gemini-4-hydrogen-sonar');
  });
}
