import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const source = 'file:///C:/Agent%20Hub/%E6%B5%8B%E8%AF%95/generated_images/antigravity/preview.png';
const original = readFileSync(new URL('../src-tauri/icons/128x128.png', import.meta.url));
const thumbnail = readFileSync(new URL('../src-tauri/icons/32x32.png', import.meta.url));

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  for (const locale of ['zh', 'en']) {
    test(`localized stale-model notice and details in ${mode} (${locale})`, async ({ page }, info) => {
      const phone = mode === 'mobile';
      const english = locale === 'en';
      const theme = english ? 'dark' : 'light';
      const font = english ? 24 : 14;
      const notice = english ? "This model is no longer available." : '这个模型已不可用，请重新选择。';
      const message = english ? "This account doesn't support the selected model." : '当前账户不支持所选模型';
      const details = english ? 'View error details' : '查看报错详情';
      if (phone) await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript(({ locale, font }) => {
        localStorage.setItem('codex-switch:language', locale);
        localStorage.setItem('codex-switch.web.language.v1', locale);
        localStorage.setItem('codex-switch:global-font-size', String(font));
      }, { locale, font });
      const error = { message: 'HTTP 400', additionalDetails: JSON.stringify({ error: {
        code: 'model_unavailable_for_account', message: 'client.chat.modelUnavailableForAccount',
      } }) };
      await page.route('**/history-fixture.json', route => route.fulfill({ json: {
        thread: { id: 'routing', cwd: '', preview: '', updatedAt: 1 }, activeTurn: null, tokens: 0, error: '',
        turns: [{ id: 'turn', status: 'failed', error, items: [
          { id: 'question', type: 'userMessage', text: english ? 'Check this draft.' : '请检查这份草稿。' },
        ] }],
      } }));
      await page.goto('/e2e/image-history-harness.html?mode=' + (phone ? 'web' : mode));
      if (english) await page.getByRole('button', { name: 'Theme' }).click();
      const status = page.locator('[data-request-error] [role=status]');
      await expect(status).toContainText(notice);
      await expect(page.locator('[data-model-unavailable]')).toHaveCount(1);
      await expect(page.locator('[data-interrupted]')).toHaveCount(0);
      expect(await status.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const shot = (name: string) => page.screenshot({
        path: info.outputPath(`${mode}-${theme}-${font}-${name}.png`), animations: 'disabled', caret: 'initial',
      });
      await shot('stale');
      const toggle = mode === 'local' ? page.getByLabel(details, { exact: true })
        : page.getByRole('button', { name: details, exact: true });
      await toggle.click();
      const panel = page.locator(mode === 'local' ? '[data-request-error] pre' : '.chat-detail-stack');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(message);
      if (mode !== 'local') {
        await expect(panel.locator('.chat-model-error-details')).toHaveCSS('max-width', '400px');
        await expect(panel.locator('pre')).toHaveCount(0);
        if (!phone) {
          const dialog = page.getByRole('dialog').filter({ has: panel });
          await expect(dialog).toHaveCSS('opacity', '1');
          await expect(dialog).not.toHaveClass(/zoom-(enter|appear)/);
        }
      }
      await expect(panel).toBeInViewport({ ratio: 0.99 });
      await expect(page.locator('body')).not.toContainText('client.chat.modelUnavailableForAccount');
      await shot('details');
    });
  }

  test(`managed generated file opens and downloads the original bytes in ${mode}`, async ({ page }, info) => {
    const phone = mode === 'mobile';
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    const sources = new Set<string>();
    await page.route('**/history-fixture.json', route => route.fulfill({ json: {
      thread: { id: 'preview', cwd: '', preview: '', updatedAt: 1 }, activeTurn: null, tokens: 0, error: '',
      turns: [{ id: 'turn', status: 'completed', items: [{ id: 'reply', type: 'agentMessage',
        text: `![Antigravity](${source})` }] }],
    } }));
    await page.route(/(image-preview\.json|__codex_switch__\/api\/invoke)$/, route => {
      const body = route.request().postDataJSON();
      const request = body.args?.request ?? body;
      sources.add(request.source);
      const full = request.original === true || request.variant === 'original';
      const data = { url: 'data:image/png;base64,' + (full ? original : thumbnail).toString('base64') };
      return route.fulfill({ json: body.args ? { ok: true, result: { data } } : data });
    });
    await page.goto('/e2e/image-history-harness.html?mode=' + (phone ? 'web' : mode));
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await page.getByRole('button', { name: 'Theme' }).click();
      await page.getByRole('button', { name: /放大查看：Antigravity/ }).click();
      if (mode !== 'local') await page.getByRole('button', { name: /^(查看)?原图$/ }).click();
      const image = page.locator('.cs-image-stage img');
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(128);
      expect([...sources]).toEqual([source]);
      await page.screenshot({ path: info.outputPath(`${mode}-${theme}-preview.png`),
        animations: 'disabled', caret: 'initial' });
      await page.locator('.cs-image-stage').click({ button: 'right' });
      const downloaded = page.waitForEvent('download');
      await page.getByRole('menuitem', { name: '下载图片', exact: true }).click();
      expect(readFileSync(await (await downloaded).path())).toEqual(original);
      await page.keyboard.press('Escape');
      await expect(image).toHaveCount(0);
    }
  });
}
