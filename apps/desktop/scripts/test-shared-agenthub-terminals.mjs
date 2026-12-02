import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

// Run the desktop Vite hosted-terminal configuration on 1507 and the isolated Rust test
// web_server::hosted_streams_smoke::serves_isolated_hosted_terminal on 1508 with
// REMOTEAI_SHARED_TERMINAL_UI=1. Start with a fresh host and the Web submodule initialized.
const output = fileURLToPath(new URL('../../../.codex-tmp/agenthub-terminal-sharing/', import.meta.url));
await mkdir(output, { recursive: true });
const desktop = await chromium.connectOverCDP('http://127.0.0.1:9386');
const pc = desktop.contexts()[0].pages().find(page => page.url().includes('/e2e/agenthub-terminal.html?device='));
if (!pc) throw new Error('Start the isolated hosted terminal smoke server with REMOTEAI_SHARED_TERMINAL_UI=1.');
const browser = await chromium.launch(testBrowserLaunchOptions());
const web = await browser.newPage({ viewport: { width: 1100, height: 680 } });
const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const url = 'http://127.0.0.1:1507/e2e/agenthub-terminal.html';
const tabs = page => page.getByRole('tab');
const screen = page => page.locator('[role="tabpanel"]:visible .xterm-rows');
const capture = async (page, name, marker) => {
  await page.mouse.move(1, 1);
  await expect(screen(page)).toContainText(marker);
  await page.screenshot({ path: path.join(output, name + '.png') });
};
const shellId = (page, index) => tabs(page).nth(index).getAttribute('aria-controls');
async function command(page, expression) {
  const input = page.locator('[role="tabpanel"]:visible .xterm-helper-textarea');
  await input.focus();
  await input.pressSequentially(expression);
  await input.press('Enter');
}

try {
  await pc.getByRole('button', { name: /^终\s*端$/ }).click();
  await expect(screen(pc)).toContainText('PS ', { timeout: 120_000 });
  await command(pc, "Write-Output ('AgentHub session ' + $PID)");
  await expect(screen(pc)).toContainText(/AgentHub session \d+/);
  const first = await shellId(pc, 0);
  const marker = (await screen(pc).innerText()).match(/AgentHub session \d+/)[0];
  for (const viewer of [web, mobile]) {
    await viewer.goto(url);
    await viewer.locator('button[aria-expanded]').first().click();
    await expect(tabs(viewer)).toHaveCount(1);
    expect(await shellId(viewer, 0)).toBe(first);
    await expect(screen(viewer)).toContainText(marker);
  }
  await web.getByRole('button', { name: /新建终端|New terminal/i }).click();
  await expect(tabs(web)).toHaveCount(2);
  await expect(tabs(web).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(screen(web)).toContainText('PS ', { timeout: 120_000 });
  await command(web, "Write-Output ('Opened from Web ' + $PID)");
  await expect(screen(web)).toContainText(/Opened from Web \d+/);
  const second = await shellId(web, 1);
  for (const viewer of [pc, mobile]) {
    await expect(tabs(viewer)).toHaveCount(2, { timeout: 10_000 });
    expect(await shellId(viewer, 1)).toBe(second);
    await expect(tabs(viewer).first()).toHaveAttribute('aria-selected', 'true');
  }
  await capture(pc, 'desktop-local', marker);
  await capture(mobile, 'web-mobile', marker);
  await tabs(web).first().click();
  await capture(web, 'web-desktop', marker);
  await pc.getByRole('button', { name: /^本\s*机$/ }).click();
  await pc.getByRole('button', { name: /^终\s*端$/ }).click();
  await expect(tabs(pc)).toHaveCount(2);
  expect(await shellId(pc, 1)).toBe(second);
  await tabs(pc).first().click();
  await expect(screen(pc)).toContainText(marker);
  await capture(pc, 'desktop-remote', marker);
  await web.reload();
  await web.locator('button[aria-expanded]').first().click();
  await expect(tabs(web)).toHaveCount(2);
  await expect(screen(web)).toContainText(/Opened from Web \d+/);
  await web.locator('[data-overflow-tab]').nth(1).getByRole('button').click();
  for (const viewer of [pc, web, mobile]) {
    await expect(tabs(viewer)).toHaveCount(1, { timeout: 10_000 });
    expect(await shellId(viewer, 0)).toBe(first);
  }
  console.log('Verified both PTY IDs, output replay, live creation and close across desktop and mobile views.');
  console.log('Retained the first shell for the physical Android fixture. Screenshots: ' + output);
} finally {
  await browser.close();
  await desktop.close();
}
