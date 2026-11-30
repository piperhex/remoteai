import { expect, test } from '@playwright/test';

for (const enlarged of [false, true]) {
  test(`hosted images stay on the client ${enlarged ? 'dark enlarged narrow' : 'light default'}`, async ({ page }, info) => {
    const external: string[] = [];
    const requested: string[] = [];
    const opened: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 135;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#1677ff'; context.fillRect(0, 0, 240, 135);
      context.fillStyle = '#ffffff'; context.font = '20px sans-serif'; context.fillText('Remote AI', 65, 73);
      return canvas.toDataURL('image/png');
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://lan-images.test:1513') { external.push(url.href); await route.abort(); return; }
      if (url.pathname !== '/__codex_switch__/api/invoke') { await route.continue(); return; }
      const { command, args } = route.request().postDataJSON() as { command: string; args: { url?: string } };
      if (command === 'hosted_open_url') {
        opened.push(args.url!); await route.fulfill({ json: { ok: true, result: null } }); return;
      }
      if (command === 'get_proxy_conversation_attachment') {
        await route.fulfill({ json: { ok: true, result: 'https://images.example/proxy.png' } }); return;
      }
      expect(command).toBe('hosted_image_load');
      expect(route.request().headers()['x-api-key']).toBe('image-fixture-key');
      requested.push(args.url!);
      await route.fulfill({ json: args.url!.endsWith('.svg')
        ? { ok: false, error: 'client.workspaceActions.thisImageCannotBeDisplayedRightNow' }
        : { ok: true, result: png } });
    });
    await page.setViewportSize({ width: enlarged ? 800 : 1280, height: 1000 });
    await page.goto(`/e2e/hosted-images-harness.html${enlarged ? '?dark&font=20' : ''}`);
    expect(await page.evaluate(() => isSecureContext)).toBe(false);
    await expect.poll(() => requested.length).toBeGreaterThanOrEqual(10);
    await expect(page.locator('[data-testid="conversation"] img').first()).toHaveAttribute('src', png);
    await expect(page.locator('[data-testid="skill"] img')).toHaveAttribute('src', png);
    await page.getByTestId('proxy').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-testid="proxy"] img').first()).toHaveAttribute('src', png);
    expect(await page.locator('[data-testid="theme"] [style*="background-image"]').count()).toBe(2);
    await expect(page.getByTestId('fallback')).toBeVisible();
    await page.getByTestId('edit').click(); await expect(page.getByTestId('edited')).toHaveText('true');
    await page.getByRole('button', { name: '查看主题来源', exact: true }).click();
    await page.getByRole('button', { name: '在线预览', exact: true }).click();
    await expect.poll(() => opened).toEqual([
      'https://github.com/example/theme', 'https://dreamskin.cc/preview?themeVersion=community-version',
    ]);
    for (const element of await page.locator('img').all()) await element.scrollIntoViewIfNeeded();
    const images = await page.locator('img').evaluateAll(elements => elements.map(image => ({
      src: image.getAttribute('src'), complete: image.complete, width: image.naturalWidth,
    })));
    expect(images.every(image => image.src?.startsWith('data:image/png;base64,') && image.complete && image.width > 0)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath('hosted-images.png'), fullPage: true, animations: 'disabled' });
    await page.getByRole('button', { name: 'Client skill', exact: true }).click();
    await expect(page.getByRole('dialog').locator('img')).toHaveAttribute('src', png);
    await page.screenshot({ path: info.outputPath('hosted-image-detail.png'), animations: 'disabled' });
    expect(external).toEqual([]); expect(errors).toEqual([]);
  });
}
