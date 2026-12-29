import { test, expect } from '@playwright/test';
import { localBackend, nativeShell } from './cli-gui-support';
import { dragReasoning, savedVariant } from './antigravity-models';

for (const mode of ['local', 'remote', 'web']) {
  for (const enlarged of [false, true]) {
    test(`${mode}: Antigravity slider and legacy model ID ${enlarged ? 'dark enlarged' : 'default'}`,
      async ({ page }, info) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        if (enlarged) await page.setViewportSize({ width: 960, height: 850 });
        if (mode === 'local') await nativeShell(page);
        await localBackend(page);
        const saved = await savedVariant(page);
        const options = (mode === 'local' ? '&native' : '') + (enlarged ? '&dark&large' : '');
        await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&antigravitySlider&saved&inheritedAccess${options}`,
          { waitUntil: 'domcontentloaded' });
        const trigger = page.getByRole('button', { name: /^模型与推理强度/ });
        await expect(trigger).toContainText('gemini-3.1-pro低', { timeout: 30_000 });
        await expect(trigger).not.toHaveAttribute('data-model-unavailable', 'true');
        await trigger.click();
        const slider = page.getByRole('slider', { name: '推理强度' });
        await expect(slider).toHaveValue('0');
        await expect(slider).toHaveAttribute('max', '2');
        await expect(page.getByRole('button', { name: '持续模式', exact: true })).toHaveCount(0);
        await dragReasoning(page, 0, 0.5);
        await expect.poll(saved).toMatchObject({ model: 'gemini-3.1-pro', effort: 'medium' });
        await expect(trigger).toContainText('gemini-3.1-pro中');
        await expect(slider).toHaveAttribute('aria-valuetext', '中');
        await page.screenshot({
          path: info.outputPath(mode + '-slider.png'), animations: 'disabled', caret: 'initial',
        });
        await page.getByRole('button', { name: '恢复推荐推理强度' }).click();
        await expect.poll(saved).toMatchObject({ model: 'gemini-3.1-pro', effort: 'high' });
        await slider.press('Escape');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(trigger).toContainText('gemini-3.1-pro高', { timeout: 30_000 });
        expect(errors).toEqual([]);
      });
  }
}
