import { expect, test, type Locator, type Page } from '@playwright/test';
import type { GuiAutoSwitchSettings } from '../../../shared/conversation/autoSwitchSettings';
import { managedImages, managedSettings } from './antigravity-settings-fixture';
import { accountThreads, poolUsage } from './concurrent-accounts-fixture';
import { localBackend } from './cli-gui-support';

const screens = [
  { dark: false, font: 14 }, { dark: true, font: 14 },
  { dark: false, font: 24 }, { dark: true, font: 24 },
];

async function launch(page: Page, mode: string, { dark, font }: typeof screens[number]) {
  await page.setViewportSize(font === 14 ? { width: 1440, height: 960 } : { width: 970, height: 810 });
  await localBackend(page, true, { threads: accountThreads });
  let settings: GuiAutoSwitchSettings = managedSettings;
  const images = managedImages();
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    const respond = (result: unknown) => route.fulfill({ json: { ok: true, result } });
    if (command === 'codex_gui_set_auto_switch_settings') settings = args.settings;
    if (['codex_gui_set_auto_switch_settings', 'codex_gui_auto_switch_settings'].includes(command)) {
      return respond(settings);
    }
    if (command === 'codex_gui_usage_summary') return respond(poolUsage(args?.threadId, settings));
    if (command === 'codex_gui_image_settings') return respond(await images.read());
    if (command === 'codex_gui_set_image_account') return respond(await images.write(args.selection));
    if (command === 'codex_gui_set_image_input_account') return respond(await images.writeInput(args.selection));
    return route.fallback();
  });
  const flags = (dark ? '&dark' : '') + (font === 24 ? '&maximum' : '');
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&concurrent&managedFallback${flags}`);
}

async function open(page: Page, mode: string) {
  if (mode === 'web') {
    await page.getByRole('button', { name: 'Agent Hub 设置', exact: true }).click();
  } else {
    const expand = page.getByRole('button', { name: '展开对话列表', exact: true });
    if (await expand.isVisible()) await expand.click();
    await page.getByRole('button', { name: /alex@example.com/ }).click();
    await page.locator('.ant-popover').getByRole('button', { name: 'Agent Hub 设置' }).click();
  }
  const dialog = page.getByRole('dialog', { name: /Agent Hub 设置/ });
  await dialog.getByRole('tab', { name: '自动切号' }).click();
  await expect(dialog.getByRole('switch', { name: '自动切换账号', exact: true })).toBeChecked();
  return dialog;
}

async function scrollModels(page: Page, list: Locator) {
  const holder = list.locator('.rc-virtual-list-holder');
  await expect.poll(() => holder.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await holder.hover();
  await page.mouse.wheel(0, 2400);
  await expect(list.getByRole('option').last()).toBeInViewport({ ratio: 1 });
  const metrics = await holder.evaluate(el => ({
    gap: el.closest('.ant-select-dropdown')!.getBoundingClientRect().right - el.getBoundingClientRect().right,
    width: getComputedStyle(el, '::-webkit-scrollbar').width,
  }));
  expect(Math.abs(metrics.gap)).toBeLessThan(2);
  expect(metrics.width).toBe('8px');
}

async function verifyAccountTable(page: Page, dialog: Locator, shot: Screenshot) {
  const table = dialog.getByRole('table');
  const cells = table.locator('th, tbody td:nth-child(2)');
  await expect(cells).toHaveCount(10);
  const hostFont = await dialog.locator('#gui-auto-switch-threshold').evaluate(el => getComputedStyle(el).fontSize);
  await expect(table).toHaveCSS('font-size', hostFont);
  await expect(table.locator('th').first()).toHaveCSS('font-size', hostFont);
  await expect(dialog.locator('label[for="gui-fallback-model"]')).toHaveCSS('font-size', hostFont);
  expect(await cells.evaluateAll(items => items.filter(cell => cell.scrollWidth > cell.clientWidth)
    .map(cell => cell.textContent))).toEqual([]);
  const region = table.locator('..');
  await region.scrollIntoViewIfNeeded();
  const metrics = await region.evaluate(el => ({
    gap: el.parentElement!.getBoundingClientRect().right - el.getBoundingClientRect().right,
    width: getComputedStyle(el, '::-webkit-scrollbar').width,
    overflow: el.scrollWidth > el.clientWidth,
  }));
  expect(Math.abs(metrics.gap)).toBeLessThan(2);
  expect(metrics.width).toBe('8px');
  await shot('accounts');
  if (metrics.overflow) {
    await region.hover();
    await page.mouse.wheel(2000, 2000);
    await expect.poll(() => region.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft))
      .toBeLessThanOrEqual(1);
    await expect(table.getByRole('spinbutton').last()).toBeInViewport({ ratio: 1 });
    await shot('threshold');
  }
}

type Screenshot = (state: string) => Promise<void>;

async function verifyFallback(
  page: Page, dialog: Locator, mode: string, font: number, shot: Screenshot,
) {
  const save = dialog.getByRole('button', { name: /保\s*存/ });
  const picker = dialog.getByRole('combobox', { name: '选择模型' });
  await expect(save).toBeDisabled();
  await expect(save).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await picker.click();
  const list = page.locator('.ant-select-dropdown:visible');
  await expect(list).toContainText('gemini-4-hydrogen-sonar');
  await expect(list).not.toContainText('gemini-3.1-flash-image');
  await expect(list).not.toContainText('gemini-nano-banana-3');
  await scrollModels(page, list);
  await shot('catalog');
  await picker.fill('sonar');
  await expect(picker).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(list.getByRole('option')).toHaveCount(1);
  const holder = list.locator('.rc-virtual-list-holder');
  await expect.poll(() => holder.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await shot('search');
  await list.getByText('gemini-4-hydrogen-sonar', { exact: true }).click();
  await expect(save).toBeEnabled();
  await save.click();
  if (mode === 'web') {
    await expect(save).toBeDisabled();
    await dialog.locator('.ant-modal-close').click();
  }
  await expect(dialog).toBeHidden();
  await open(page, mode);
  await expect(dialog).toContainText('gemini-4-hydrogen-sonar');
  if (font === 24) {
    await picker.evaluate(el => el.closest('.ant-select')!.scrollIntoView({ block: 'center' }));
  }
  await expect(picker).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(dialog.locator('#gui-fallback-model')).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (font === 24) {
    // Read both columns in one frame while the modal is still animating.
    const labels = dialog.locator('label[for="gui-auto-switch-provider"], label[for="gui-auto-switch-mode"]');
    await expect(labels).toHaveCount(2);
    const [modeLeft, providerLeft] = await labels.evaluateAll(items =>
      items.map(el => el.getBoundingClientRect().left));
    expect(providerLeft).toBe(modeLeft);
  }
  await shot('saved');
}

async function verifyImageSettings(page: Page, dialog: Locator, mode: string, shot: Screenshot) {
  const imageTab = dialog.getByRole('tab', { name: '图像设置' });
  await imageTab.click();
  const provider = dialog.getByRole('button', { name: /Antigravity/ });
  await provider.click();
  const output = dialog.getByRole('radio', { name: 'gemini-nano-banana-3' });
  await expect(dialog.getByRole('radio', { name: 'gemini-3.1-flash-image' })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'gemini-3.1-pro' })).toHaveCount(0);
  await output.click();
  await expect(output).toBeChecked();
  await shot('generation');
  await dialog.getByRole('button', { name: '图片输入', exact: true }).click();
  await provider.click();
  await expect(output).toHaveCount(0);
  await expect(dialog.getByRole('radio', { name: 'gemini-3.1-pro' })).toBeVisible();
  await shot('vision');
  await dialog.locator('.ant-modal-close').click();
  await expect(dialog).toBeHidden();
  await open(page, mode);
  await imageTab.click();
  await expect(dialog.getByRole('button', { name: '图像生成', exact: true }))
    .toHaveAttribute('aria-pressed', 'true');
  await expect(provider).toContainText('gemini-nano-banana-3');
}

for (const mode of ['local', 'remote', 'web']) {
  for (const screen of screens) {
    const label = [mode, screen.dark ? 'dark' : 'light', screen.font].join('-');
    test(`explicit managed fallback and image settings ${label}`, async ({ page }, info) => {
      const shot = async (state: string) => {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: info.outputPath(label + '-' + state + '.png'), animations: 'disabled',
          caret: 'initial', style: 'input { caret-animation: manual; }' });
      };
      await launch(page, mode, screen);
      const dialog = await open(page, mode);
      await verifyFallback(page, dialog, mode, screen.font, shot);
      await verifyAccountTable(page, dialog, shot);
      await verifyImageSettings(page, dialog, mode, shot);
    });
  }
}
