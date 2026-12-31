import { existsSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { localBackend } from './cli-gui-support';
import { savedVariant } from './antigravity-models';
import { sliderProvider } from './antigravity-slider-provider';

// The host and shared picker ship in separate repositories. Verify both compatible pins.
const grouped = existsSync(new URL('../../../shared/conversation/AntigravityPicker.tsx', import.meta.url));

for (const mode of ['remote', 'web']) {
  test(`${mode}: group managed versions and preserve real IDs`, async ({ page }, info) => {
    await localBackend(page);
    const saved = await savedVariant(page);
    await page.route('**/__codex_switch__/api/invoke', route => {
      if (route.request().postDataJSON().command !== 'list_providers') return route.fallback();
      return route.fulfill({ json: { ok: true, result: [sliderProvider()] } });
    });
    await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&antigravitySlider&saved&inheritedAccess`,
      { waitUntil: 'domcontentloaded' });
    const trigger = page.getByRole('button', { name: /^模型与推理强度/ });
    await expect(trigger).toContainText('Gemini 3.1 Pro低', { timeout: 30_000 });
    const slider = page.getByRole('slider', { name: '推理强度' });
    await trigger.click();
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
