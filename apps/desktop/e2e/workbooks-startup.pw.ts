import { expect, test } from '@playwright/test';
import { back, capture, cells, edit, formula, frame, ready, row, select, start, visit } from './workbooks-support';

if (process.env.WORKBOOK_WEBKIT === '1') test.use({ browserName: 'webkit', launchOptions: {} });

const editorAsset = /\/assets\/workbooks\/editor(?:-[a-f0-9]{16})?\.js$/;

if (process.env.WORKBOOK_PRODUCTION === '1') {
  test('uses the response nonce in the sandbox and reopens a saved workbook', async ({ page, browserName }) => {
    await start(page, 'local');
    const nonce = '3c-qGtMAxgB3f7UH0AJMhQ';
    await page.route('/', async route => {
      const response = await route.fetch();
      const marker = `<meta name="remoteai-frame-script" nonce="${nonce}">`;
      const body = (await response.text()).replace('<head>', '<head>' + marker);
      const policy = `script-src 'nonce-${nonce}' 'self' 'wasm-unsafe-eval'`;
      await route.fulfill({ response, body, headers: { ...response.headers(), 'content-security-policy': policy } });
    });
    // Fulfill both requests through Playwright. A synthetic top page alone loses the server's loopback
    // address space in Chromium, and its sandbox cannot reach the real local script.
    await page.route(editorAsset, async route => route.fulfill({ response: await route.fetch() }));
    await visit(page, 'local');
    await page.locator('.workbook-add').click();
    await ready(page, '工作簿1');
    await expect(page.locator('.workbook-editor')).toHaveAttribute('sandbox', 'allow-scripts');
    const script = frame(page).locator('script[src]');
    expect(await script.evaluate(node => (node as HTMLScriptElement).nonce)).toBe(nonce);
    await edit(page, 'A1', '=SUM(13,29)');
    await back(page);
    await row(page).first().click();
    await ready(page, '工作簿1');
    await select(page, 'A1');
    await expect(formula(page)).toHaveValue('=SUM(13,29)');
    expect(await cells(page, ['A1'])).toEqual([42]);
    await capture(page, 'hosted-' + browserName + '-reopened');
  });
}

test('a failed preload still allows first use without a manual retry', async ({ page }) => {
  await start(page, 'local');
  await page.route(editorAsset, route => route.abort(), { times: 1 });
  const failed = page.waitForEvent('requestfailed', request => editorAsset.test(request.url()));
  await visit(page, 'local');
  await failed;
  await expect(page.locator('.workbook-editor')).toHaveCount(0, { timeout: 6000 });
  await expect(page.locator('.workbook-notice')).toHaveCount(0);
  await page.locator('.workbook-add').click();
  await ready(page, '工作簿1');
  await expect(row(page)).toHaveCount(1);
});

test('a stalled script releases a new workbook without creating a phantom file', async ({ page }) => {
  await start(page, 'local');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(editorAsset, async route => {
    await pending;
    await route.abort();
  }, { times: 1 });
  const notice = page.locator('.workbook-notice:visible');
  try {
    await visit(page, 'local');
    await page.locator('.workbook-add').click();
    await expect(page.locator('.workbook-space [role=status]')).toContainText('正在打开工作簿');
    await expect(notice).toContainText('无法读取本机工作簿', { timeout: 20_000 });
    await expect(page.locator('.workbook-add')).toBeEnabled();
    await expect(row(page)).toHaveCount(0);
  } finally { release(); }
  await notice.getByRole('button', { name: '重试' }).click();
  await ready(page, '工作簿1');
  await expect(row(page)).toHaveCount(1);
});

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' unlocks the list and retries an unresponsive editor', async ({ page, browserName }) => {
    const dark = mode === 'remote' || mode === 'phone';
    const label = browserName + '-' + mode + (dark ? '-dark-19' : '-light-14');
    await start(page, mode, { dark, size: dark ? 19 : 14 });
    await visit(page, mode);
    await page.locator('.workbook-add').click();
    await ready(page, '工作簿1');
    await edit(page, 'A1', '=SUM(13,29)');
    await back(page);
    await expect(row(page)).toHaveCount(1);

    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(editorAsset, async route => {
      await pending;
      await route.fulfill({ contentType: 'text/javascript', body: '' });
    }, { times: 1 });
    try {
      await visit(page, mode);
      await row(page).first().click();
      await expect(page.locator('.workbook-space [role=status]')).toContainText('正在打开工作簿');
      await capture(page, label + '-starting');
    } finally { release(); }
    const notice = page.locator('.workbook-notice:visible');
    await expect(notice).toContainText('无法读取本机工作簿', { timeout: 6000 });
    await expect(page.locator('.workbook-add')).toBeEnabled();
    await expect(row(page)).toHaveCount(1);
    await capture(page, label + '-startup-failed');
    await notice.getByRole('button', { name: '重试' }).click();
    await ready(page, '工作簿1');
    await select(page, 'A1');
    await expect(formula(page)).toHaveValue('=SUM(13,29)');
    expect(await cells(page, ['A1'])).toEqual([42]);
    await capture(page, label + '-startup-retried');
  });
}
