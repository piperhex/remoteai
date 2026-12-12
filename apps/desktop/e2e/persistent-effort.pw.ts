import { expect, test, type Locator, type Page } from '@playwright/test';
import defaults from '../src/modelReasoningDefaults.json' with { type: 'json' };
import { modelSettingsBackend } from './model-settings-backend';

test.describe.configure({ timeout: 120_000 });
const output = '../../.codex-tmp/astra-persistent';
const selection = { model: 'gpt-6.3-astra', effort: 'persistent' };
const displayName = 'GPT-6.3-Astra';

async function capturePicker(page: Page, trigger: Locator, entry: string) {
  const bounds = (await trigger.boundingBox())!;
  const clip = { x: Math.floor(bounds.x + bounds.width - 350), y: Math.floor(bounds.y - 186),
    width: 422, height: 242 };
  await page.screenshot({ path: `${output}/${entry}.png`, clip, animations: 'disabled' });
}

async function checkEnlargedPicker(page: Page, trigger: Locator, entry: string) {
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: entry === 'local' ? 620 : 920, height: viewport.height });
  await page.evaluate(() => document.documentElement.style.setProperty('--app-font-scale', '1.3'));
  const slider = page.getByRole('slider', { name: '推理强度' });
  const infinity = page.getByRole('button', { name: '持续模式', exact: true });
  await expect(slider).toHaveCSS('height', '24px');
  await expect(infinity).toHaveCSS('width', '28px');
  await expect(page.getByRole('button', { name: '选择模型', exact: true })).toContainText(displayName);
  await capturePicker(page, trigger, `${entry}-large`);
  await page.evaluate(() => document.documentElement.style.removeProperty('--app-font-scale'));
  await page.setViewportSize(viewport);
}

async function dragToInfinity(page: Page, trigger: Locator, entry: string) {
  const slider = page.getByRole('slider', { name: '推理强度' });
  const infinity = page.getByRole('button', { name: '持续模式', exact: true });
  const box = (await slider.boundingBox())!;
  const icon = (await infinity.boundingBox())!;
  const y = box.y + box.height / 2;
  const start = async () => {
    await page.mouse.move(box.x + box.width / 5, y);
    await page.mouse.down();
    await page.mouse.move(icon.x + icon.width / 2, y, { steps: 12 });
    await expect(page.getByText('继续按住即可启用')).toBeVisible();
  };
  await start();
  await expect(trigger).toContainText('高');
  await page.mouse.up();
  await expect(slider).toHaveAttribute('aria-valuetext', '超高');
  await expect(infinity).toHaveAttribute('aria-pressed', 'false');
  await expect(trigger).toContainText('超高');
  const speed = page.locator('.request-speed-button:visible');
  await speed.hover();
  const tooltip = page.locator('.ant-tooltip:visible').filter({ hasText: /^超快模式/ });
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveCSS('opacity', '1');
  await capturePicker(page, trigger, `${entry}-ultra`);
  await start();
  await capturePicker(page, trigger, `${entry}-hold`);
  await expect(infinity).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.up();
  await expect(slider).toHaveAttribute('aria-valuetext', '持续模式');
  await expect(trigger).toContainText('持续');
  await expect(page.getByText('使用额度消耗更快')).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(page.getByText('使用额度消耗更快')).toBeHidden();
  await capturePicker(page, trigger, entry);
  await checkEnlargedPicker(page, trigger, entry);
}

async function checkSlider(page: Page, trigger: Locator, entry: string) {
  await trigger.click();
  const infinity = page.getByRole('button', { name: '持续模式', exact: true });
  await expect(infinity).toBeHidden();
  await page.getByRole('button', { name: '选择模型', exact: true }).click();
  await page.getByRole('menuitemradio', { name: displayName }).click();
  const slider = page.getByRole('slider', { name: '推理强度' });
  await expect(slider).toHaveAttribute('aria-valuetext', '中');
  await expect(slider).toHaveAttribute('max', '6');
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await slider.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuetext', '高');
  await expect(infinity).toHaveAttribute('aria-pressed', 'false');
  const icon = (await infinity.boundingBox())!;
  expect(icon.x).toBeGreaterThan(box.x + box.width);
  expect(icon.y + icon.height / 2).toBeCloseTo(y, 0);
  const speed = page.locator('.request-speed-button:visible');
  await speed.click();
  await expect(speed).toHaveAttribute('data-speed', 'fast');
  await page.mouse.move(0, 0);
  await expect(page.locator('.ant-tooltip:visible')).toHaveCount(0);
  await capturePicker(page, trigger, `${entry}-high`);
  await infinity.click();
  await expect(slider).toHaveAttribute('aria-valuetext', '持续模式');
  await expect(infinity).toHaveAttribute('aria-pressed', 'true');
  await infinity.press('Space');
  await expect(slider).toHaveAttribute('aria-valuetext', '高');
  await speed.click();
  await expect(speed).toHaveAttribute('data-speed', 'ultrafast');
  await expect(speed).toHaveAccessibleName(/^超快模式/);
  await dragToInfinity(page, trigger, entry);
  await speed.click();
  await expect(speed).toHaveAttribute('data-speed', 'normal');
  await infinity.dragTo(slider, { targetPosition: { x: 8, y: 12 } });
  await expect(slider).toHaveAttribute('aria-valuetext', '低');
  await slider.press('End');
  await slider.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuetext', '超高');
  await expect(infinity).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: '恢复推荐推理强度' }).click();
  await expect(slider).toHaveAttribute('aria-valuetext', '中');
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', '持续模式');
  await slider.press('Escape');
  await expect(slider).toBeHidden();
}

test('persistent effort survives reload and is sent while usage is refreshing', async ({ page }) => {
  const backend = modelSettingsBackend();
  backend.addModel({ id: selection.model, model: selection.model, displayName, isDefault: false,
    defaultReasoningEffort: 'medium', supportedReasoningEfforts: defaults['gpt-6.3-astra']
      .map(reasoningEffort => ({ reasoningEffort, description: '' })) });
  await backend.attach(page.context());
  try {
    await page.goto('/e2e/model-settings-harness.html', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '对话 a' }).click();
    const trigger = page.getByRole('button', { name: /^模型与推理强度/ });
    await checkSlider(page, trigger, 'local');
    await expect.poll(() => backend.saved.get('a')?.selection).toEqual(selection);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(trigger).toHaveText('GPT-6.3-Astra持续');
    await page.getByRole('textbox', { name: '聊天消息' }).fill('继续检查');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => backend.sends[0]).toMatchObject({ ...selection, threadId: 'a' });
  } finally { backend.releaseUsage(); }
});

test('remote desktop and web both end at persistent, with Ultra one step back', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 1250 });
  await page.route('**/__codex_switch__/api/invoke', route =>
    route.fulfill({ json: { ok: true, result: { totalTokens: 123, estimatedCostUsd: 0 } } }));
  await page.goto('/e2e/chat-quota-harness.html', { waitUntil: 'domcontentloaded' });
  for (const entry of ['remote', 'web']) {
    const trigger = page.getByTestId(entry).getByRole('button', { name: /^模型与推理强度/ });
    await checkSlider(page, trigger, entry);
    await expect(trigger).toHaveAccessibleName(/GPT-6\.3-Astra.*持续模式/);
  }
  for (const label of ['en', 'ja', 'ru', 'zh']) {
    await page.getByLabel('Language').selectOption(label);
    const name = { en: 'Persistent', ja: '継続', ru: 'Непрерывно', zh: '持续' }[label]!;
    await expect(page.getByTestId('web').locator('.chat-model-effort')).toHaveText(name);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = page.getByTestId('web').getByRole('button', { name: /GPT-6\.3-Astra.*持续模式/ });
  await expect(mobile).toHaveText('∞');
  await page.getByTestId('web').locator('.chat-composer').screenshot({
    path: `${output}/mobile-compact.png`, animations: 'disabled',
  });
  await page.getByTestId('web').getByRole('textbox', { name: '聊天消息' }).fill('继续检查');
  await expect(mobile).toContainText('GPT-6.3-Astra · ∞');
  await page.getByTestId('web').locator('.chat-composer').screenshot({
    path: `${output}/mobile-composer.png`, animations: 'disabled',
  });
});
