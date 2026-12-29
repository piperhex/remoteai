import { expect, test } from '@playwright/test';
import { hostedTerminalFixture } from './hosted-terminal-fixture';
import { clickTerminalLink } from './terminal-link-actions';
import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';

test.beforeEach(async ({ page }) => {
  // Profiles are account metadata outside this isolated terminal host; never contact a user's account.
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const body = route.request().postDataJSON() as { command: string };
    expect(['get_cloud_auth_state', 'codex_gui_browser']).toContain(body.command);
    const result = body.command === 'codex_gui_browser' ? { tabs: [] } : { authenticated: false };
    await route.fulfill({ json: { ok: true, result } });
  });
});

for (const enlarged of [false, true]) {
  test(`hosted HTTP terminal ${enlarged ? 'dark enlarged narrow' : 'light default'}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: enlarged ? 800 : 1280, height: 800 });
    const fixture = await hostedTerminalFixture(page);
    await page.goto(`/e2e/hosted-terminal-harness.html${enlarged ? '?dark=1&font=20' : ''}`, { waitUntil: 'domcontentloaded' });
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    await page.getByTestId('open-terminal').click();
    await expect(page.locator('.xterm-rows')).toContainText('PowerShell');
    await expect.poll(() => fixture.push.acknowledgements).toBeGreaterThan(0);
    expect(fixture.push.streams).toBe(1);
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('echo HOSTED_HTTP_OK'); await page.keyboard.press('Enter');
    await expect.poll(() => fixture.requests.filter(value => value.args?.request?.type === 'write')
      .map(value => value.args?.request?.data).join('')).toContain('echo HOSTED_HTTP_OK\r');
    await page.screenshot({ path: testInfo.outputPath('hosted-terminal.png') });
    fixture.output('\r\nhttp://127.0.0.1:3000/\r\n');
    await clickTerminalLink(page, 'http://127.0.0.1:3000/');
    const menu = page.getByRole('dialog');
    await expect(menu.getByRole('button')).toHaveCount(1);
    await expect(menu.getByRole('button')).toHaveText('在客户端浏览器中打开');
    await page.screenshot({ path: testInfo.outputPath('hosted-link-menu.png') });
    await menu.getByRole('button').click();
    expect(fixture.requests.some(value => value.command === 'hosted_terminal_open_link')).toBe(true);
  });
}

test('hosted SSH project browser reads files through the client channel', async ({ page }, testInfo) => {
  const fixture = await hostedTerminalFixture(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/e2e/hosted-terminal-harness.html');
  await page.getByTestId('open-ssh').click();
  await expect(page.locator('.xterm-rows')).toContainText('fixture@host');
  await page.getByText('README.md', { exact: true }).first().click();
  await expect.poll(() => fixture.requests.some(value => value.command === 'codex_gui_ssh_files'
    && value.args?.request?.type === 'readChunk')).toBe(true);
  await expect(page.locator('.ssh-project-browser')).toContainText('README.md');
  await page.screenshot({ path: testInfo.outputPath('hosted-ssh-project-files.png') });
});

test('hosted local project file menu keeps host actions and touch parity', async ({ page }, testInfo) => {
  await hostedEventsFixture({ key: 'hosted-terminal-smoke-test-key' }).route(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/e2e/hosted-terminal-harness.html?project=1');
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  const row = page.getByRole('treeitem', { name: 'src', exact: true });
  await row.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: '在资源管理器中打开', exact: true })).toBeVisible();
  const actions = await page.getByRole('menuitem').allTextContents();
  await page.screenshot({ path: testInfo.outputPath('hosted-project-file-menu.png') });
  await page.keyboard.press('Escape');
  await page.mouse.move(0, 0);
  await row.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 900, clientY: 180 });
  await expect(page.getByRole('menuitem', { name: '在资源管理器中打开', exact: true })).toBeVisible();
  await row.dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 1 });
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(actions);
});

test('real hosted PTY uses authenticated same-origin streams', async ({ page }, testInfo) => {
  test.skip(process.env.REMOTEAI_HOSTED_SMOKE_REAL !== '1', 'root starts the isolated Rust host explicitly');
  await page.setViewportSize({ width: 1280, height: 800 });
  const calls: { action: string; command?: string; args?: { request?: { type?: string } } }[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/__codex_switch__/streams')) calls.push(request.postDataJSON());
  });
  await page.goto('/e2e/hosted-terminal-harness.html');
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  const opening = page.waitForResponse(response => response.url().endsWith('/__codex_switch__/streams')
    && response.request().postDataJSON().action === 'open');
  await page.getByTestId('open-terminal').click();
  const { result: owner } = await (await opening).json() as { result: {
    id: string; token: string; result: { id: string };
  } };
  await expect(page.locator('.xterm-rows')).toContainText('PS ', { timeout: 20_000 });
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('echo HOSTED_PTY_VERIFIED'); await page.keyboard.press('Enter');
  await expect.poll(async () => (await page.locator('.xterm-rows > div').allTextContents())
    .some(line => line.trim() === 'HOSTED_PTY_VERIFIED')).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('real-hosted-pty-light.png') });
  expect(calls.every(call => call.action !== 'poll' && call.action !== 'pollMany')).toBe(true);
  const resizeCount = () => calls.filter(value => value.args?.request?.type === 'resize').length;
  const initialResizes = resizeCount();
  await page.setViewportSize({ width: 800, height: 600 });
  await expect.poll(resizeCount).toBeGreaterThan(initialResizes);
  await page.screenshot({ path: testInfo.outputPath('real-hosted-pty-narrow.png') });
  const rejects = await page.evaluate(async identity => {
    const send = (body: object) => fetch('/__codex_switch__/streams', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': 'hosted-terminal-smoke-test-key' },
      body: JSON.stringify(body),
    }).then(response => response.json());
    return Promise.all([
      send({ action: 'poll', id: identity.id, token: 'other-tab-owner', cursor: 0 }),
      send({ action: 'invoke', id: identity.id, token: identity.token,
        command: 'codex_gui_terminal_command', args: { request: { type: 'write', id: 'foreign-terminal', data: 'x' } } }),
    ]);
  }, owner);
  expect(rejects.map(value => value.ok)).toEqual([false, false]);
  const crossOrigin = await page.request.post('http://127.0.0.1:1507/__codex_switch__/streams', {
    headers: { Host: 'lan-terminal.test:1507', Origin: 'http://unrelated.invalid',
      'X-API-Key': 'hosted-terminal-smoke-test-key' },
    data: { action: 'close', id: owner.id, token: owner.token },
  });
  expect(crossOrigin.status()).toBe(403);
  await page.getByRole('button', { name: '关闭终端 1', exact: true }).click();
  await expect.poll(() => calls.some(value => value.action === 'close')).toBe(true);
  await expect(page.locator('.xterm-rows')).toHaveCount(0);
});
