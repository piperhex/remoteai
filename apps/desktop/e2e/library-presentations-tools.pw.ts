import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchOptions, modes, sample, start, startupTimeout, type View } from './library-presentations-support';

test.use({ launchOptions });

const assistant = { name: 'AI 助手', exact: true };
const comment = '请确认交付日期';

function press(button: Locator, phone: boolean) {
  return phone ? button.tap() : button.click();
}

async function checkAssistant(page: Page, { host, phone, capture }: View) {
  const launcher = host.locator('.presentation-bar').getByRole('button', assistant);
  const dialog = page.getByRole('dialog', assistant);
  await expect(page.getByRole('button', assistant)).toHaveCount(1);
  await expect(launcher).toHaveAttribute('aria-pressed', 'false');
  await expect(launcher).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  if (phone) expect((await launcher.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  const fullscreen = host.locator('.pf-fullscreen-toggle');
  if (!phone) await fullscreen.click();
  await press(launcher, phone);
  await expect(launcher).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog).toContainText('milestones.pptx');
  await capture('dock-assistant');
  await press(dialog.getByRole('button', { name: '关闭', exact: true }), phone);
  await expect(launcher).toHaveAttribute('aria-pressed', 'false');
  await expect(dialog).toBeHidden();
  if (!phone) await fullscreen.click();
}

async function checkTools({ frame, phone, capture }: View) {
  const sheet = frame.locator('.pptxv-mobile-sheet-body');
  const dismiss = frame.getByText('全部关闭', { exact: true }).first();
  if (await dismiss.isVisible()) await dismiss.click();
  await press(frame.locator('.pptxv-stage img:visible').first(), phone);
  for (const key of ['slides', 'insert', 'inspector', 'comments', 'notes']) {
    const button = frame.locator('[data-mobile-action=' + key + ']');
    await press(button, phone);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    if (key === 'comments') await sheet.locator('.pptxv-mobile-comment-add textarea').fill(comment);
    if (key === 'notes') {
      const notes = frame.locator('.pptxv-notes-rich-editor');
      if (!await notes.isVisible()) await press(frame.locator('[data-notes-control=toggleRich]'), phone);
      await notes.fill('核对交付时间');
    }
    await capture('dock-' + key);
    if (key !== 'comments') continue;
    // A floating launcher used to intercept this click even though the button was visible in the frame.
    await press(sheet.locator('.pptxv-mobile-comment-add button'), phone);
    await expect(sheet.locator('article textarea')).toHaveValue(comment);
    await capture('dock-posted');
  }
}

for (const mode of modes) test.describe('presentation tools ' + mode, () => {
  if (mode === 'phone') test.use({ viewport: { width: 393, height: 820 }, isMobile: true, hasTouch: true });
  for (const large of [false, true]) test(large ? 'dark enlarged' : 'light default', async ({ page }) => {
    const view = await start(page, mode, { large });
    const { phone, host, save, back, capture } = view;
    const launcher = page.getByRole('button', assistant);
    await expect(launcher).toBeVisible();
    await view.importFile(sample);
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    if (!phone) await page.setViewportSize(mode === 'web' ? { width: 861, height: 820 } : { width: 1200, height: 680 });
    await checkAssistant(page, view);
    await checkTools(view);
    await press(save, phone);
    await expect(host.locator('.presentation-bar [role=status]')).toBeHidden();
    await press(back, phone);
    await expect(host).toBeHidden();
    await expect(launcher).toBeVisible();
    await capture('dock-list');
  });
});
