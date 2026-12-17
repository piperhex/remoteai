import { expect, test, type Page } from '@playwright/test';
import { DEMO_ACCOUNTS } from '../src/demo';
import { cloudStorage, enterDiscovery, preferences, startDesktop, startWeb, swipeToEnd } from './mind-map-support';

const output = process.env.TOTP_OUTPUT ?? '../../.codex-tmp/totp/';
const web = 'http://127.0.0.1:15935/web/';
const modes = ['local', 'remote', 'web', 'phone'] as const;
type Mode = typeof modes[number];
const desktop = (mode: Mode) => mode === 'local' || mode === 'remote';
const email = 'olivia@example.test';
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const original = {
  note: 'Original note', expiresAt: '2030-07-16',
  privateDetails: { alias: 'Personal', password: 'fixture', phoneNumber: '5550101', totpSecret: '' },
};
const account = {
  ...DEMO_ACCOUNTS[0], ...original, id: 'matching', email, agentIdentity: false, official: false,
  metadataEditable: true, accountSource: 'codex',
};

async function start(page: Page, mode: Mode) {
  const store = { added: false, current: account, writes: 0, fail: false };
  const save = (details: typeof original) => {
    store.writes++;
    if (store.fail) throw new Error('fixture unavailable');
    store.current = { ...store.current, ...details };
    return store.current;
  };
  const storage = cloudStorage();
  if (desktop(mode)) {
    storage.accountHost = (command, args) => {
      if (command === 'list_accounts') return store.added ? [store.current] : [];
      if (command === 'antigravity_account_request') return [];
      if (command === 'cloud_sync_totp') return args;
      if (command === 'update_account_note') return save((args as { input: typeof original }).input);
    };
    await startDesktop(page, storage, () => ({}));
  } else {
    await startWeb(page, storage);
    await page.route('https://map.test/sync/accounts/web-summary', route => {
      const summary = { ...store.current, privateDetails: undefined, source: 'personal' };
      return route.fulfill({ json: { accounts: store.added ? [summary] : [] } });
    });
    await page.route('https://map.test/sync/accounts/matching/details', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: store.current });
      expect(route.request().method()).toBe('PATCH');
      if (store.fail) { store.writes++; return route.fulfill({ status: 503, json: {} }); }
      return route.fulfill({ json: save(route.request().postDataJSON()) });
    });
    await page.route('https://map.test/sync/totp', route => route.fulfill({
      json: route.request().method() === 'PUT' ? route.request().postDataJSON() : { modifiedAt: null },
    }));
  }
  return store;
}

async function capture(page: Page, name: string) {
  await page.waitForTimeout(350);
  await expect(page.locator('.adm-toast-main:visible,.adm-toast-mask:visible')).toHaveCount(0);
  for (const sheet of await page.locator('.totp-entry-sheet:visible,.totp-binding-popup:visible').all()) {
    const layout = await sheet.evaluate(node => ({
      color: getComputedStyle(node).backgroundColor,
      overflow: node.scrollWidth - node.clientWidth,
    }));
    expect(layout.color).not.toBe('rgba(0, 0, 0, 0)');
    expect(layout.overflow).toBeLessThanOrEqual(1);
  }
  for (const code of await page.locator('.verification-number:visible').all()) {
    expect(await code.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.evaluate(() => document.fonts.ready);
  // A navigation or theme change can leave Chromium with a blank frame for one paint.
  await expect.poll(async () => {
    const frame = await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled' });
    return frame.length;
  }).toBeGreaterThan(12_000);
}

async function enter(page: Page, mode: Mode) {
  await enterDiscovery(page, mode, web);
  await page.getByRole('button', { name: '2FA', exact: true }).click();
}

async function add(page: Page, mode: Mode) {
  if (mode === 'phone') await page.locator('.verification-add').click();
  if (desktop(mode)) await page.locator('.totp-manager-actions button').click();
  else await page.getByText('手动添加', { exact: true }).filter({ visible: true }).click();
}

async function edit(page: Page, mode: Mode) {
  if (desktop(mode)) await page.locator('.totp-code-actions button').first().click();
  else {
    await page.locator('.verification-card header button').click();
    await page.getByRole('menuitem', { name: '编辑密钥' }).click();
  }
}

async function checkPrivacy(page: Page) {
  const dialog = page.getByRole('dialog').filter({ hasText: title });
  await expect(dialog).not.toContainText(email);
  await dialog.getByRole('button', { name: '显示账号邮箱' }).click();
  await expect(dialog).toContainText(email);
  await dialog.getByRole('button', { name: '隐藏账号邮箱' }).click();
  await expect(dialog).not.toContainText(email);
}

async function verifyNote(page: Page, label: string) {
  await page.locator('.account-note-edit:visible').first().click();
  const note = page.locator('.account-note-modal');
  await expect(note.locator('#account-totp-secret')).toHaveValue(secret);
  await expect(note.locator('#account-totp-secret')).toHaveAttribute('type', 'password');
  await expect(note.locator('.account-totp-preview')).toBeEnabled();
  await expect(note.locator('#account-note-textarea')).toHaveValue(original.note);
  await expect(note.locator('#account-alias')).toHaveValue(original.privateDetails.alias);
  await expect(note.locator('#account-phone-number')).toHaveValue(original.privateDetails.phoneNumber);
  await expect(note.locator('#account-password')).toHaveValue(original.privateDetails.password);
  await expect(note.locator('#account-expiration-date')).toHaveValue(original.expiresAt);
  await capture(page, label + '-note');
  await note.locator('.note-cancel-button').click();
}

async function verifyWebNote(page: Page, mode: Mode, label: string) {
  if (mode === 'phone') await page.getByRole('tab', { name: '账号', exact: true }).click();
  else await page.locator('.desktop-sidebar').getByRole('button', { name: '账号', exact: true }).click();
  await page.locator('.account-row-main').click();
  const code = page.locator('.account-inline-code');
  await expect(code).toHaveText(/^\d{6}$/);
  await expect(page.locator('.account-detail-section').filter({ has: code })).toContainText(original.note);
  await code.scrollIntoViewIfNeeded();
  await capture(page, label + '-note');
}

const action = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const title = '绑定 2FA 密钥？';
const preset = '官方 ChatGPT 账户';
const save = (page: Page) => action(page, /^保\s*存(密钥)?$/).click();

async function removeIndependentCopy(page: Page, mode: Mode) {
  if (desktop(mode)) await page.locator('.totp-code-actions button').last().click();
  else {
    await page.locator('.verification-card header button').click();
    await page.getByRole('menuitem', { name: '删除密钥' }).click();
  }
  await expect(page.getByText('只删除独立密钥？账户备注中的密钥会保留。')).toBeVisible();
  if (desktop(mode)) {
    await page.mouse.move(1, 1);
    await expect(page.locator('.ant-message-notice:visible,.ant-tooltip:visible')).toHaveCount(0);
  }
  await capture(page, mode + '-remove');
  const dialog = page.locator(desktop(mode) ? '.ant-popconfirm' : '.adm-dialog');
  await dialog.getByRole('button', { name: /^删\s*除$/ }).click();
  if (desktop(mode)) {
    await expect(page.locator('.totp-code-actions button')).toHaveCount(0);
    await expect(page.getByText('已绑定账户', { exact: true })).toHaveCount(1);
  } else await expect(page.locator('.verification-card')).toHaveCount(0);
}

async function checkConflicts(page: Page, mode: Mode) {
  if (mode === 'phone') await page.setViewportSize({ width: 393, height: 873 });
  await preferences(page, 14, false);
  const store = await start(page, mode);
  const other = 'JBSWY3DPEHPK3PXP';
  store.current = { ...account, privateDetails: { ...account.privateDetails, totpSecret: other } };
  store.added = true;
  await enter(page, mode);
  await add(page, mode);
  await action(page, preset).click();
  const identity = page.getByRole('textbox', { name: 'ChatGPT 登录邮箱' });
  const field = page.locator('input[type="password"]:visible');
  await identity.fill(email);
  await field.fill('otpauth://totp/ChatGPT:another@example.test?secret=' + secret);
  await save(page);
  await expect(page.getByText('密钥中的邮箱与填写的邮箱不同，请核对后再保存。')).toBeVisible();
  await expect(identity).toHaveValue(email);
  await field.fill(secret);
  await save(page);
  await expect(page.getByText('账户已有其他密钥')).toBeVisible();
  await capture(page, mode + '-occupied');
  expect(store.current.privateDetails.totpSecret).toBe(other);
  store.current = { ...account, official: true, metadataEditable: false };
  await enter(page, mode);
  await expect(page.getByText('账户为只读')).toBeVisible();
  await capture(page, mode + '-readonly');
  await add(page, mode);
  await action(page, preset).click();
  await identity.fill(email);
  await field.fill(other);
  await save(page);
  await expect(page.getByText('账户为只读')).toHaveCount(2);
  store.current = account;
  await enter(page, mode);
  await expect(page.getByText('同一邮箱有多条记录，无法确定绑定对象')).toHaveCount(2);
  await expect(page.getByText(title)).toHaveCount(0);
  await capture(page, mode + '-ambiguous');
  expect(store.writes).toBe(0);
}

async function switchLanguage(page: Page, mode: Mode, language: string) {
  await page.evaluate(({ desktop, language }) => {
    if (desktop) {
      window.dispatchEvent(new CustomEvent('fixture-codex-switch:language-changed', { detail: language }));
      return;
    }
    const key = 'codex-switch.web.language.v1';
    localStorage.setItem(key, language);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: language }));
  }, { desktop: desktop(mode), language });
}

for (const mode of modes) {
  test.describe(mode, () => {
    test.use({ hasTouch: mode === 'phone' });
    if (mode === 'phone') test('custom eight-digit codes fit a small phone at enlarged text size', async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 680 });
      await preferences(page, 20, true);
      await start(page, mode);
      await enter(page, mode);
      await add(page, mode);
      await page.locator('#totp-secret').fill('otpauth://totp/Example:alex?digits=8&secret=' + secret);
      await save(page);
      await expect(page.locator('.verification-number')).toHaveText(/^\d{4} \d{4}$/);
      await capture(page, 'phone-compact-eight');
    });
    test('preset stays readable and editable when switching languages offline', async ({ page }) => {
      await page.setViewportSize(mode === 'phone' ? { width: 360, height: 800 } : { width: 940, height: 820 });
      await preferences(page, 20, false);
      await start(page, mode);
      await enter(page, mode);
      await add(page, mode);
      const service = page.locator('#issuer,#totp-service');
      await service.fill('GitHub');
      await page.context().setOffline(true);
      const choice = page.locator('.ant-input-affix-wrapper').filter({ has: service }).getByRole('button');
      const hints = new Set<string>();
      let previous = await choice.textContent();
      for (const language of ['en', 'ja', 'ru', 'zh'] as const) {
        await switchLanguage(page, mode, language);
        await expect(choice).not.toHaveText(previous!);
        await expect(choice).toContainText('ChatGPT');
        previous = await choice.textContent();
        await expect(service).toHaveValue('GitHub');
        expect(await choice.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2);
        if (language === 'ru') await capture(page, mode + '-ru-custom');
        await choice.click();
        await expect(service).toHaveValue('ChatGPT');
        const hint = page.locator('.totp-binding-hint,.verification-binding-hint');
        await expect(hint).toContainText('ChatGPT');
        hints.add(await hint.innerText());
        if (language === 'ru') await capture(page, mode + '-ru-preset');
        await choice.click();
        await service.fill('GitHub');
      }
      await page.context().setOffline(false);
      expect(hints.size).toBe(4);
    });
    for (const large of [false, true]) {
      const label = mode + (large ? '-large-dark' : '-light');
      test(label + ' links a pending key from outside the 2FA page', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => {
          errors.push(error.message);
          console.error(error.stack);
        });
        if (mode === 'phone') await page.setViewportSize({ width: 393, height: 873 });
        else if (large) await page.setViewportSize({ width: 980, height: 760 });
        await preferences(page, large ? 20 : 14, large);
        const store = await start(page, mode);
        await enter(page, mode);
        await add(page, mode);
        await page.getByLabel('服务名称', { exact: true }).fill('GitHub');
        await capture(page, label + '-custom');
        await action(page, preset).click();
        await page.getByRole('textbox', { name: 'ChatGPT 登录邮箱' }).fill('Olivia@example.test');
        await page.locator('input[type="password"]:visible').fill(secret);
        await capture(page, label + '-preset');
        if (mode === 'phone') {
          const panel = page.locator('.totp-entry-fields');
          if (await panel.evaluate(node => node.scrollHeight > node.clientHeight)) {
            await swipeToEnd(page, panel);
            await expect(page.locator('#totp-period')).toBeInViewport({ ratio: .95 });
            await capture(page, label + '-settings');
          }
        }
        await save(page);
        await expect(page.getByText('待绑定', { exact: true })).toBeVisible();
        await capture(page, label + '-pending');
        await expect(page.getByText(title)).toHaveCount(0);
        store.added = true;
        if (desktop(mode)) {
          await page.locator('.app-sidebar').getByRole('button', { name: '账户管理' }).click();
          await page.evaluate(() => window.dispatchEvent(new Event('fixture-accounts-changed')));
        } else await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.getByText(title)).toBeVisible({ timeout: 25000 });
        await checkPrivacy(page);
        await capture(page, label + '-prompt');
        expect(store.writes).toBe(0);
        await action(page, /^绑\s*定$/).click();
        await expect(page.getByText(title)).toHaveCount(0);
        expect(store.writes).toBe(1);
        expect(store.current).toMatchObject({ ...original, privateDetails: { ...original.privateDetails,
          totpSecret: secret } });
        if (desktop(mode)) await verifyNote(page, label);
        else await verifyWebNote(page, mode, label);
        await enter(page, mode);
        await expect(page.getByText('已绑定账户', { exact: true })).toHaveCount(1);
        await expect(page.locator('.totp-code-card,.verification-card')).toHaveCount(1);
        await capture(page, label + '-linked');
        expect(errors).toEqual([]);
      });
    }
    test('conflicting QR codes, existing secrets and ambiguous keys never write account details',
      async ({ page }) => checkConflicts(page, mode));
    test('custom names and declined links stay independent; failed saves can be retried', async ({ page }) => {
      if (mode === 'phone') await page.setViewportSize({ width: 393, height: 873 });
      await preferences(page, 14, false);
      const store = await start(page, mode);
      store.added = true;
      await enter(page, mode);
      await add(page, mode);
      await page.getByLabel('服务名称', { exact: true }).fill('ChatGPT');
      await page.locator('#accountName,#totp-account').fill(email);
      await page.locator('input[type="password"]:visible').fill(secret);
      await save(page);
      await expect(page.locator('.totp-code-card,.verification-card')).toHaveCount(1);
      await expect(page.getByText(title)).toHaveCount(0);
      await edit(page, mode);
      await action(page, preset).click();
      await save(page);
      await expect(page.getByText(title)).toBeVisible();
      await action(page, '保持独立').click();
      await enter(page, mode);
      await expect(page.getByText(title)).toHaveCount(0);
      await expect(page.getByText('待绑定', { exact: true })).toHaveCount(0);
      expect(store.writes).toBe(0);
      await capture(page, mode + '-declined');
      await edit(page, mode);
      await action(page, preset).click();
      await save(page);
      store.fail = true;
      await action(page, /^绑\s*定$/).click();
      await expect(page.getByText(/未能绑定。独立密钥已保留/)).toBeVisible();
      await expect(page.getByText('fixture unavailable')).toHaveCount(0);
      await expect(action(page, /^绑\s*定$/)).toBeEnabled();
      expect(store.current.privateDetails.totpSecret).toBe('');
      await capture(page, mode + '-retry');
      store.fail = false;
      await action(page, /^绑\s*定$/).click();
      await expect(page.getByText('已绑定账户', { exact: true })).toHaveCount(1);
      await removeIndependentCopy(page, mode);
      expect(store.writes).toBe(2);
      expect(store.current.privateDetails.totpSecret).toBe(secret);
    });
  });
}
