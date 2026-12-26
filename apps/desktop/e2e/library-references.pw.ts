import { expect, test, type Locator, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import type { DocumentModule } from '../../../shared/conversation/discoveryDocument';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { chooseHost } from './device-link-checks';
import { menu, row } from './library-gestures';
import { closeLibraryFile } from './library-navigation';
import { navigation, profile, withChat } from './library-reference-host';
import { tools } from './library-support';
import { editor, newFile, pressAndHold } from './mind-map-support';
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

async function openDraft(page: Page, mode: Mode) {
  const input = page.locator(mode === 'local' ? '[role=textbox][contenteditable=true]:visible'
    : '.chat-composer textarea:visible').first();
  await expect(input).toBeEditable({ timeout: 35_000 });
  if (mode !== 'local') {
    await expect(page.locator('.chat-connection-status:visible')).toContainText(/P2P|Relay/, { timeout: 25_000 });
  }
  if (mode === 'phone') await page.getByRole('button', { name: '打开聊天列表' }).click();
  await page.getByText('发布准备', { exact: true }).filter({ visible: true }).first().click({ timeout: 20_000 });
  await expect(input).toBeEditable();
  return input;
}

async function exercise(page: Page, mode: Mode, prefix: string) {
  const input = await openDraft(page, mode);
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
    if (index > 0) await expect(chip(page, `[${item.page}] ${item.attachment}`)).toHaveCount(1);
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

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

async function operation(host: Page, module: DocumentModule, command: Record<string, unknown>) {
  const file = await host.evaluate(kind =>
    window.discoveryAgent?.attachments?.find(item => item.discovery?.module === kind), module);
  expect(file?.discovery?.binding, module).toBeTruthy();
  const requestId = randomUUID();
  const challenge = digest(requestId + ':' + file!.discovery!.binding);
  const input = { ...command, module, id: file!.discovery!.id, limit: 2 * 1024 * 1024 };
  await host.evaluate(async ({ requestId, input, challenge }) => {
    Object.assign(window.discoveryAgent!, { requestId, command: input, result: undefined });
    const event = { method: 'discovery/document', params: { requestId, challenge } };
    if (window.remoteGuiFixture) window.remoteGuiFixture.emitGuiEvent(event);
    else await window.chatTest.emitEvent(event);
  }, { requestId, input, challenge });
  await host.waitForFunction(() => !!window.discoveryAgent?.result, undefined, { timeout: 12_000 });
  return host.evaluate(() => window.discoveryAgent!.result!);
}

async function sendReferences(page: Page, mode: Mode, host: Page) {
  const input = await openDraft(page, mode);
  await input.fill('核对这些文档，把思维导图的中心主题改成发布准备。');
  for (const item of documents) {
    const target = await create(page, mode, item);
    await target.click({ button: 'right' });
    await menu(page).getByRole('menuitem', { name: label, exact: true }).click();
    await expect(chip(page, item.attachment)).toHaveCount(1);
  }
  await host.evaluate(() => { window.discoveryAgent = {}; });
  await page.getByRole('button', { name: '发送消息', exact: true }).filter({ visible: true }).first().click();
  await host.waitForFunction(() => !!window.discoveryAgent?.attachments?.length, undefined, { timeout: 15_000 });
  const files = await host.evaluate(() => window.discoveryAgent!.attachments!);
  expect(files).toHaveLength(documents.length);
  expect(files.find(file => file.kind === 'ssh')).toMatchObject({ name: profile.name, path: 'ssh-profile://dev' });
  expect(files.find(file => file.discovery?.module === 'mind-map')?.name)
    .toBe('[思维导图] ' + documents[3].attachment);
  expect(new Set(files.flatMap(file => file.discovery ? [file.discovery.binding] : [])).size).toBe(4);
}

async function readOriginal(host: Page, module: DocumentModule) {
  const read = await operation(host, module, { action: 'read' });
  expect(read.status, module).toBe('read');
  return Buffer.from(read.data!, 'base64');
}

async function verifySave(page: Page, mode: Mode, host: Page) {
  await sendReferences(page, mode, host);
  expect((await readOriginal(host, 'notes')).toString('utf8')).toContain(notes.marker);
  expect((await readOriginal(host, 'workbooks')).subarray(0, 2).toString()).toBe('PK');
  const board = JSON.parse((await readOriginal(host, 'boards')).toString());
  expect(board).toMatchObject({ type: 'excalidraw', version: 2 });
  const bytes = await readOriginal(host, 'mind-map');
  const book = JSON.parse(bytes.toString('utf8'));
  book.sheets[0].root.topic = '发布准备';
  const save = { action: 'save', data: Buffer.from(JSON.stringify(book)).toString('base64'), revision: digest(bytes) };
  expect((await operation(host, 'mind-map', save)).status).toBe('saved');
  expect((await operation(host, 'mind-map', save)).status).toBe('changed');
  expect((await readOriginal(host, 'notes')).toString('utf8')).toContain(notes.marker);
  await navigation(page, mode, '发现').click();
  const panel = mode === 'phone' ? page : page.getByRole('group', { name: '思维导图', exact: true });
  await panel.getByRole('button', { name: '思维导图', exact: true }).click();
  if (mode === 'phone') await row(page, documents[3].name).click();
  await expect(editor(page).locator('.me-root .me-tpc')).toHaveText('发布准备', { timeout: 20_000 });
  await capture(page, mode + '-saved');
  return 'sent' as const;
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test.describe(mode + ' original', () => {
    const mobile = mode === 'phone';
    test.use({ hasTouch: true, isMobile: mobile,
      viewport: mobile ? { width: 393, height: 852 } : { width: 1360, height: 890 } });
    test('reads a mixed selection and edits only the referenced map through the connected client', async ({ page }) => {
      test.slow();
      await withChat(page, mode, false, host => verifySave(page, mode, host));
    });
  });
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
