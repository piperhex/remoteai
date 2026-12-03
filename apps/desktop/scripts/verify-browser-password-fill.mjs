import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { connectBrowserOverlay } from './browser-data-test-menu.mjs';

// Use the isolated WebView2 harness and fictional credentials only.
const endpoint = 'http://127.0.0.1:9355';
const fixtureOrigin = 'http://127.0.0.1:18449';
const harness = 'http://127.0.0.1:1572/e2e/browser-data-harness.html';
const output = fileURLToPath(new URL('../../../.codex-tmp/aws-password-fill/', import.meta.url));
const username = 'fixture-user@example.test', secret = 'fictional-split-password';
const submit = '<button>Sign in</button>';
const email = '<label>Email <input type="email" autocomplete="email" required></label>';
const password = '<label>Password <input type="password" autocomplete="current-password"></label>';

const server = createServer((request, response) => {
  const split = request.url === '/split';
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(`<!doctype html><title>Two-step sign-in fixture</title>
    <style>body{font:16px system-ui;padding:24px}main{max-width:400px}input,button{display:block;margin:10px 0;padding:6px}</style>
    <main><h1>Two-step sign-in fixture</h1>
    <form>${email}${split ? '<button id="next_button">Next</button>' : password + submit}</form><output></output></main>
    <script>
    const form = document.querySelector('form');
    form.onsubmit = event => {
      event.preventDefault();
      document.querySelector('output').textContent = 'Submitted';
    };
    if (${split}) document.querySelector('#next_button').onclick = event => {
      event.preventDefault();
      form.outerHTML = '<section>${password}<button type="button" id="signin_button">Sign in</button></section>';
      const field = document.querySelector('input');
      document.querySelector('#signin_button').onclick = () => document.querySelector('output').textContent = 'Submitted';
      field.focus();
    };
    </script>`);
});

async function navigate(page, engine, path) {
  const url = fixtureOrigin + path, address = page.getByLabel('页面地址', { exact: true });
  await address.fill(url);
  await address.press('Enter');
  if (!engine) await expect.poll(async () => {
    try { engine = await chromium.connectOverCDP('http://127.0.0.1:9356'); return true; }
    catch { return false; }
  }, { timeout: 30000 }).toBe(true);
  const sitePage = () => engine.contexts()[0].pages().find(candidate => candidate.url() === url);
  await expect.poll(() => Boolean(sitePage())).toBe(true);
  return { engine, site: sitePage() };
}

async function seedAccount(page, site) {
  await site.getByLabel('Email').fill(username);
  await site.getByLabel('Password').fill(secret);
  await site.getByRole('button', { name: 'Sign in' }).click();
  const save = page.getByRole('dialog', { name: '保存此网站的密码？', exact: true });
  await expect(save).toBeVisible();
  await save.getByLabel('密码库口令').fill('browser-test-passphrase');
  await save.getByRole('button', { name: '解锁密码库' }).click();
  await save.getByRole('button', { name: /保\s*存/ }).click();
  await expect(save).toBeHidden();
}

async function verifyPickerManagement({ page, site, choices, mode }) {
  const footer = choices.getByRole('button', { name: '密码管理', exact: true });
  const rows = choices.locator('.password-suggestions-scroll');
  await expect(choices.getByText('选择要填入的账号', { exact: true })).toHaveCount(0);
  assert.ok(await rows.evaluate(el => el.scrollHeight === el.clientHeight));
  if (mode === 'remote') {
    await site.getByLabel('Email').press('Escape');
    await expect(choices).toBeHidden();
    await site.getByLabel('Email').click();
    await site.getByLabel('Email').press('ArrowDown');
    await expect(choices.locator('[data-browser-password-entry]').first()).toBeFocused();
    await choices.page().keyboard.press('Tab');
    await expect(footer).toBeFocused();
    await choices.page().keyboard.press('Enter');
  } else await footer.click();
  const manager = page.getByRole('tabpanel', { name: '密码管理', exact: true });
  await expect(manager).toContainText(username);
  await expect(choices).toBeHidden();
  await manager.screenshot({ path: `${output}${mode}-picker-manager.png` });
  for (let index = 0; index < 6; index++) {
    await manager.getByRole('button', { name: '添加密码' }).click();
    const editor = page.getByRole('dialog', { name: '添加密码' });
    await editor.getByLabel('用户名', { exact: true }).fill(`fixture-account-${index + 1}`);
    await editor.getByLabel('密码', { exact: true }).fill('another-fictional-password');
    await editor.getByRole('button', { name: /保\s*存/ }).click();
    await expect(editor).toBeHidden();
  }
  await page.getByRole('button', { name: '关闭 密码管理', exact: true }).click();
  await site.getByLabel('Email').click();
  await expect(choices).toBeVisible();
  await expect(choices.locator('[data-browser-password-entry]')).toHaveCount(7);
  const footerTop = (await footer.boundingBox()).y;
  assert.ok(await rows.evaluate(el => el.scrollHeight > el.clientHeight));
  await rows.hover();
  await rows.page().mouse.wheel(0, 750);
  await expect.poll(() => rows.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)).toBe(true);
  assert.equal((await footer.boundingBox()).y, footerTop);
  await choices.screenshot({ path: `${output}${mode}-scroll-end.png` });
}

async function verifyFill(page, mode) {
  let engine, overlay;
  try {
    const scope = `browser-data-${mode}`;
    await page.evaluate(async scope => {
      await window.__TAURI_INTERNALS__.invoke('browser_vault_key', { scope, request: { action: 'remove' } });
      localStorage.removeItem(`remoteai:browser-data:${scope}`);
    }, scope);
    const remote = mode === 'remote';
    await page.goto(`${harness}?mode=${mode}${remote ? '&font=20&dark' : ''}`, { waitUntil: 'domcontentloaded' });
    await page.setViewportSize(remote ? { width: 900, height: 760 } : { width: 1280, height: 860 });
    await expect(page.locator('body')).toHaveAttribute('data-ready', 'true', { timeout: 30000 });
    let site;
    ({ engine, site } = await navigate(page, engine, '/seed'));
    await seedAccount(page, site);
    ({ engine, site } = await navigate(page, engine, '/split'));
    await site.getByLabel('Email').click();
    overlay = await connectBrowserOverlay(endpoint);
    const choices = overlay.popup.getByRole('dialog', { name: '选择要填入的账号', exact: true });
    await expect(choices).toBeVisible();
    await choices.screenshot({ path: `${output}${mode}-email-suggestions.png` });
    await verifyPickerManagement({ page, site, choices, mode });
    await choices.getByRole('button', { name: new RegExp(username) }).click();
    await expect(site.getByLabel('Email')).toHaveValue(username);
    await expect(site.getByLabel('Password')).toHaveCount(0);
    await site.getByRole('button', { name: 'Next' }).click();
    await expect(site.getByLabel('Password')).toHaveValue(secret);
    assert.equal(await site.locator('output').textContent(), '');
    await site.locator('main').screenshot({ path: `${output}${mode}-password-filled.png` });
    console.log(`Windows WebView2 ${mode}: the selected account filled both steps without submitting`);
  } finally {
    await overlay?.connection.close();
    await engine?.close();
  }
}

await mkdir(output, { recursive: true });
await new Promise(resolve => server.listen(18449, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.connectOverCDP(endpoint);
  const page = browser.contexts()[0].pages().find(candidate => candidate.url().startsWith(harness));
  assert.ok(page, 'Start the isolated browser data harness before verification');
  for (const mode of ['local', 'remote']) await verifyFill(page, mode);
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
