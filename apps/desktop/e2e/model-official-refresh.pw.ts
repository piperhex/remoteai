import { expect, test } from '@playwright/test';
import { modelSettingsBackend } from './model-settings-backend';

for (const outcome of ['success', 'timeout']) {
  test(`uses Admin while official discovery is pending and handles ${outcome}`, async ({ page }) => {
    const backend = modelSettingsBackend();
    const sources = () => backend.discovery.map(query => query.source);
    await page.clock.install();
    await backend.attach(page.context());
    await page.setViewportSize({ width: 1280, height: 1100 });
    try {
      await page.goto('/e2e/model-settings-harness.html', { waitUntil: 'domcontentloaded' });
      const picker = page.getByRole('button', { name: /^模型与推理强度/ });
      const submit = page.getByRole('button', { name: '发送消息', exact: true });
      await expect(picker).toContainText('模型一');
      await page.getByRole('textbox', { name: '聊天消息' }).fill('切换账户后继续');
      await expect(submit).toBeEnabled();
      backend.pauseModels();
      backend.changeAccount('next');
      const loading = page.getByRole('button', { name: /^正在加载模型/ });
      await expect(loading).toBeEnabled();
      await expect(submit).toBeDisabled();
      await expect.poll(sources).toEqual(['official']);
      await loading.click();
      await expect.poll(() => [...sources()].sort()).toEqual(['cancel', 'official', 'official']);
      expect(backend.discovery.find(q => q.source === 'cancel')?.refreshId).toBe(backend.discovery[0].refreshId);
      await page.clock.fastForward(30_000);
      await expect.poll(() => sources().at(-1)).toBe('admin');
      await expect(submit).toBeEnabled();
      await picker.click();
      await page.getByRole('button', { name: '选择模型', exact: true }).click();
      const backup = page.getByRole('menuitemradio', { name: '备用模型' });
      const official = page.getByRole('menuitemradio', { name: '模型二' });
      await expect(backup).toBeVisible();
      await expect(official).toHaveCount(0);
      if (outcome === 'timeout') {
        await page.clock.fastForward(110_000);
        await expect(page.getByRole('alert')).toContainText('模型加载超时');
        await expect.poll(() => sources().filter(source => source === 'cancel').length).toBe(2);
        await page.clock.fastForward(60_000);
      } else {
        await page.clock.fastForward(103_000);
        await page.locator('.ant-popover-inner').screenshot({ path: '../../.codex-tmp/models-backup.png' });
      }
      backend.releaseModels();
      if (outcome === 'success') {
        await expect(official).toBeVisible();
        await expect(backup).toHaveCount(0);
        await expect(page.getByRole('alert')).toHaveCount(0);
        await page.locator('.ant-popover-inner').screenshot({ path: '../../.codex-tmp/models-official.png' });
      } else {
        await expect(backup).toBeVisible();
        await expect(official).toHaveCount(0);
      }
      await expect(submit).toBeEnabled();
      expect(sources().filter(source => source === 'admin')).toHaveLength(1);
      await page.screenshot({ path: `../../.codex-tmp/models-${outcome}.png`, animations: 'disabled', fullPage: true });
    } finally { backend.releaseModels(); backend.releaseUsage(); }
  });
}
