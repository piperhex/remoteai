import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { chooseHost } from './device-link-checks';
import { menu, row } from './library-gestures';
import { closeLibraryFile } from './library-navigation';
import { navigation, profile, withChat } from './library-reference-host';
import { tools } from './library-support';
import { newFile, pressAndHold } from './mind-map-support';
import type { Mode } from './replica-support';
import * as boards from './boards-support';
import * as books from './workbooks-support';
import * as notes from './notes-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const label = '引用到 Agent Hub';
const draft = '请帮我核对这次发布的准备事项。';
const chip = (page: Page, name: string) =>
  page.locator('button[aria-label^="移除"][aria-label$="' + name + '"]:visible');
const documents = [
  { page: 'SSH', name: profile.name, attachment: profile.name },
  { page: '笔记', name: notes.name, attachment: notes.name + '.md' },
  { page: '表格', name: tools.workbooks.name, attachment: tools.workbooks.name + '.xlsx' },
  { page: '思维导图', name: tools['mind-map'].name, attachment: tools['mind-map'].name + '.json' },
  { page: '画板', name: tools.boards.name, attachment: tools.boards.name + '.excalidraw' },
];

async function capture(page: Page, name: string) {
  await expect(page.getByText(/TypeError:|ReferenceError:/)).toHaveCount(0);
  const output = process.env.LIBRARY_SCREENSHOTS;
  if (output) await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled', caret: 'initial' });
}

async function create(page: Page, mode: Mode, item: typeof documents[number]) {
  await navigation(page, mode, '发现').click();
  const panel = mode === 'phone' ? page : page.getByRole('group', { name: item.page, exact: true });
  await panel.getByRole('button', { name: item.page, exact: true }).click();
  if (item.page === 'SSH') {
    return page.locator(mode === 'phone' ? '.discovery-ssh-connection' : '.sshw-rail .ssh-profile-card')
      .filter({ hasText: item.name });
  }
  const library = page.locator('.library-page:visible');
  await expect(library.locator('.notes-add')).toBeEnabled({ timeout: 25_000 });
  if (item.page === '笔记') await notes.create(page);
  if (item.page === '表格') {
    await library.locator('.notes-add').click();
    await books.ready(page, item.name);
    await books.edit(page, 'A1', '物料清单');
  }
  if (item.page === '思维导图') await newFile(page, item.name);
  if (item.page === '画板') await boards.create(page, item.name);
  if (mode === 'phone') await closeLibraryFile(page);
  return row(page, item.name);
}

async function reference(page: Page, target: Locator, prefix: string) {
  await target.scrollIntoViewIfNeeded();
  await target.click({ button: 'right' });
  const items = menu(page).getByRole('menuitem');
  await items.first().click({ trial: true });
  await expect(items.first()).toHaveAccessibleName(label);
  const choices = await items.allTextContents();
  expect(choices[0]).toBe(label);
  await expect(items.first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(items.first()).toBeInViewport({ ratio: 1 });
  await capture(page, prefix + '-mouse');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await pressAndHold(page, target, items.first());
  await items.first().click({ trial: true });
  await expect(items).toHaveText(choices);
  await capture(page, prefix + '-touch');
  await menu(page).getByRole('menuitem', { name: label, exact: true }).click();
}

async function checkSshShortcuts(page: Page, mode: Mode, prefix: string, input: Locator) {
  const attachments = page.locator('button[aria-label^="移除"]:visible');
  const labels = () => attachments.evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
  const original = await labels();
  for (const shortcut of ['quick', 'manage']) {
    await create(page, mode, documents[0]);
    if (shortcut === 'manage') await page.getByRole('button', { name: '管理 SSH 连接', exact: true }).click();
    const selector = shortcut === 'manage' ? '.ssh-dialog-manager .ssh-profile-card' : '.sshw-quick button';
    const target = page.locator(selector).filter({ hasText: profile.name });
    await reference(page, target, prefix + '-' + shortcut);
    await expect(input).toBeEditable();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(chip(page, profile.name)).toHaveCount(1);
    await expect(chip(page, documents[4].attachment)).toHaveCount(1);
    expect(await labels()).toEqual(original);
    await capture(page, prefix + '-' + shortcut + '-draft');
  }
}

async function exercise(page: Page, mode: Mode, prefix: string) {
  const input = page.locator(mode === 'local' ? '[role=textbox][contenteditable=true]:visible'
    : '.chat-composer textarea:visible').first();
  await expect(input).toBeEditable({ timeout: 35_000 });
  if (mode !== 'local') {
    await expect(page.locator('.chat-connection-status:visible')).toContainText(/P2P|Relay/, { timeout: 25_000 });
  }
  if (mode === 'phone') await page.getByRole('button', { name: '打开聊天列表' }).click();
  await page.getByText('发布准备', { exact: true }).filter({ visible: true }).first().click({ timeout: 20_000 });
  await expect(input).toBeEditable();
  await expect(input).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await input.fill(draft);
  await capture(page, prefix + '-before');
  for (const [index, item] of documents.entries()) {
    const target = await create(page, mode, item);
    const name = prefix + '-' + index;
    await reference(page, target, name);
    await expect(input).toBeEditable();
    if (mode === 'local') await expect(input).toHaveText(draft);
    else await expect(input).toHaveValue(draft);
    for (const { attachment } of documents.slice(0, index + 1)) {
      await expect(chip(page, attachment)).toHaveCount(1);
    }
    await capture(page, name + '-draft');
  }
  if (mode !== 'phone') await checkSshShortcuts(page, mode, prefix, input);
  if (mode === 'remote') {
    await chooseHost(page, '本地');
    await expect(page.locator('[role=textbox][contenteditable=true]:visible').first()).toHaveText('本地草稿');
    await expect(chip(page, profile.name)).toHaveCount(0);
    await chooseHost(page, 'Office PC');
    await expect(input).toHaveValue(draft);
  }
  await chip(page, documents[1].attachment).click();
  await expect(chip(page, documents[1].attachment)).toHaveCount(0);
  await expect(chip(page, profile.name)).toHaveCount(1);
  if (mode === 'local') await expect(input).toHaveText(draft);
  else await expect(input).toHaveValue(draft);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) test.describe(mode + (dark ? ' dark' : ' light'), () => {
    const viewport = mode === 'phone' ? { width: 393, height: 852 }
      : dark ? { width: 980, height: 780 } : { width: 1360, height: 890 };
    test.use({ hasTouch: true, isMobile: mode === 'phone', viewport });
    test('references all Discover rows into the current unsent draft', async ({ page }) => {
      test.slow();
      const prefix = mode + (dark ? '-dark' : '-light');
      await withChat(page, mode, dark, () => exercise(page, mode, prefix));
    });
  });
}
