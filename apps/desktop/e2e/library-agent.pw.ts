import { expect, test, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import type { DiscoveryReference } from '../../../shared/conversation/discoveryDocument';
import { digest, operation, readOriginal } from './library-document-operations';
import { answer, checkFrame, checkMenu, checkOfficePlacement, checkSlideImage, completeTurn, pointer, revealReply }
  from './library-agent-interactions';
import { navigation, withChat } from './library-reference-host';
import type { Mode } from './replica-support';
import * as notes from './notes-support';
import * as boards from './boards-support';
import * as books from './workbooks-support';
import { tools } from './library-support';
import { editor, newFile } from './mind-map-support';
import { sample } from './library-presentations-support';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const launcher = (page: Page) => page.getByRole('button', { name: 'AI 助手', exact: true });
const panel = (page: Page) => page.getByRole('dialog', { name: 'AI 助手', exact: true });
const input = (page: Page) => panel(page).locator('.chat-composer textarea');
async function capture(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  if (name.endsWith('-draft') || name.endsWith('-same-name')) {
    await expect(panel(page).locator('.chat-composer-submit')).toBeEnabled({ timeout: 20_000 });
  }
  const output = process.env.LIBRARY_SCREENSHOTS;
  if (output) await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled', caret: 'initial' });
}

async function enter(page: Page, mode: Mode, name: string) {
  await navigation(page, mode, '发现').click();
  const group = mode === 'phone' || name.startsWith('PPT') ? page : page.getByRole('group', { name, exact: true });
  await group.getByRole('button', { name, exact: true }).click();
  await expect(launcher(page)).toBeVisible({ timeout: 25_000 });
}

async function send(page: Page, host: Page, text: string, holdSend = false) {
  await host.evaluate(holdSend => { window.discoveryAgent = { holdSend }; }, holdSend);
  await input(page).fill(text);
  const button = panel(page).locator('.chat-composer-submit');
  await expect(button).toBeEnabled({ timeout: 20_000 });
  await button.click();
  await host.waitForFunction(() => !!window.discoveryAgent?.attachments?.length, undefined, { timeout: 22_000 });
  await expect(input(page)).toHaveValue('');
  return host.evaluate(() => window.discoveryAgent!.attachments!);
}

async function followUp(page: Page, host: Page, mode: Mode, original: DiscoveryReference) {
  const kind = original.module;
  const thread = await completeTurn(host);
  expect(thread).toBeTruthy();
  const question = kind === 'notes' ? '再检查一下出发时间' : '再核对一下刚才的修改';
  const answer = kind === 'notes' ? '出发时间是明早十点。' : '已核对，修改已保存。';
  const next = await send(page, host, question, true);
  expect(next).toMatchObject([{ discovery: { module: kind, id: original.id, binding: expect.any(String) } }]);
  expect(next[0].discovery?.binding).not.toBe(original.binding);
  const queue = panel(page).locator('.chat-queue');
  await expect(queue).toContainText(question);
  await expect(queue.getByRole('status')).toHaveText(testText('client.chat.sending'));
  await expect(queue.getByRole('button', { name: testText('client.chat.sendNow') })).toBeDisabled();
  await capture(page, mode + '-' + kind + '-sending');
  await host.evaluate(() => window.discoveryAgent!.releaseSend!());
  await expect(queue).toHaveCount(0);
  expect(await completeTurn(host, { question, answer })).toBe(thread);
  await revealReply(panel(page), answer);
  await expect(panel(page).getByText(question, { exact: true })).toHaveCount(1);
  await expect(queue).toHaveCount(0);
  await input(page).fill('继续');
  await expect(panel(page).locator('.chat-composer-submit')).toBeEnabled();
  await capture(page, mode + '-' + kind + '-follow-up');
  return next;
}

async function noteScenario(page: Page, host: Page, mode: Mode) {
  const regular = page.locator(mode === 'local' ? '[role=textbox][contenteditable=true]:visible'
    : '.chat-composer textarea:visible').first();
  await expect(regular).toBeEditable({ timeout: 45_000 });
  await regular.fill('主会话的待发消息');
  await enter(page, mode, '笔记');
  await launcher(page).click();
  await expect(input(page)).toHaveCount(0);
  await capture(page, mode + '-empty');
  await panel(page).getByRole('button', { name: '关闭', exact: true }).click();
  await notes.create(page);
  await capture(page, mode + '-notes-entry');
  await launcher(page).click();
  await checkNoteWindow(page, mode);
  await editNote(page, host, mode);
  if (mode === 'phone') await notes.back(page);
  await navigation(page, mode, 'Agent Hub').click();
  if (mode === 'local') await expect(regular).toHaveText('主会话的待发消息');
  else await expect(regular).toHaveValue('主会话的待发消息');
  return 'sent' as const;
}

async function checkNoteWindow(page: Page, mode: Mode) {
  await expect(panel(page)).toContainText(notes.name);
  await expect(panel(page).locator('.chat-header, .chat-sidebar, .chat-drawer')).toHaveCount(0);
  await expect(input(page)).toHaveAttribute('placeholder', /整理这篇笔记/, { timeout: 32_000 });
  await expect(input(page)).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(panel(page).getByRole('button', { name: '移动对话窗口' }))
    .toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await input(page).fill('把出发时间改为上午十点');
  await capture(page, mode + '-notes-draft');
  await checkFrame(page, panel(page), mode === 'phone');
  const title = panel(page).getByRole('button', { name: '移动对话窗口' });
  const before = (await panel(page).boundingBox())!;
  await title.press(mode === 'phone' ? 'Shift+ArrowUp' : 'Shift+ArrowLeft');
  expect((await panel(page).boundingBox())![mode === 'phone' ? 'y' : 'x'])
    .toBeLessThan(before[mode === 'phone' ? 'y' : 'x']);
  await panel(page).getByRole('button', { name: '调整对话窗口大小' }).last().press('Shift+ArrowUp');
  expect((await panel(page).boundingBox())!.height).toBeLessThan(before.height);
  await capture(page, mode + '-resized');
  await panel(page).getByRole('button', { name: '关闭', exact: true }).click();
}

async function editNote(page: Page, host: Page, mode: Mode) {
  await notes.body(page).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(notes.plan);
  await launcher(page).click();
  await expect(input(page)).toHaveValue('把出发时间改为上午十点');
  const files = await send(page, host, '把出发时间改为上午十点');
  expect(files).toHaveLength(1);
  expect(files[0].discovery?.module).toBe('notes');
  const original = await readOriginal(host, 'notes');
  expect(original.toString()).toContain(notes.plan);
  expect(Buffer.from(files[0].data!, 'base64').toString()).toContain(notes.plan);
  const changed = original.toString().replace('九点', '十点');
  const save = { action: 'save', revision: digest(original), data: Buffer.from(changed).toString('base64') };
  expect((await operation(host, 'notes', save)).status).toBe('saved');
  await expect(notes.body(page)).toContainText('明早十点');
  expect((await operation(host, 'notes', save)).status).toBe('changed');
  await panel(page).getByRole('button', { name: '关闭', exact: true }).click();
  await capture(page, mode + '-notes-saved');
  await launcher(page).click();
  const next = await followUp(page, host, mode, files[0].discovery!);
  expect(Buffer.from(next[0].data!, 'base64').toString()).toContain('明早十点');
  await panel(page).getByRole('button', { name: '关闭', exact: true }).click();
}

const modules = ['workbooks', 'mind-map', 'boards', 'presentations'] as const;
type Module = typeof modules[number];

async function create(page: Page, mode: Mode, kind: Module) {
  await enter(page, mode, kind === 'presentations' ? (mode === 'phone' ? 'PPT' : 'PPT 演示文稿') : tools[kind].title);
  if (kind === 'presentations') {
    const picker = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '导入演示文稿' }).click();
    await (await picker).setFiles(sample);
    const deck = page.locator('.presentation-page:visible');
    await expect(deck.locator('.presentation-save')).toBeEnabled({ timeout: 55_000 });
    await checkSlideImage(deck);
    const title = deck.getByRole('textbox', { name: '文件名' });
    await title.fill('进度报告.pptx');
    await title.press('Enter');
    await expect(deck.locator('.presentation-bar [role=status]')).toBeVisible();
    if (mode === 'local') await deck.locator('.pf-fullscreen-toggle').click();
    return '进度报告.pptx';
  }
  const { name } = tools[kind];
  if (kind === 'boards') {
    await boards.create(page, name);
    if (mode !== 'phone') await boards.draw(page);
  } else if (kind === 'workbooks') {
    await page.locator('.library-page:visible .notes-add').click();
    await books.ready(page, name);
    await books.edit(page, 'A1', '物料清单');
  } else await newFile(page, name);
  return name;
}

function updatePackage(original: Buffer, from: string, to: string) {
  const parts = unzipSync(original);
  let updated = false;
  for (const [key, entry] of Object.entries(parts)) {
    if (!key.endsWith('.xml')) continue;
    const xml = strFromU8(entry);
    if (!xml.includes(from)) continue;
    parts[key] = strToU8(xml.replaceAll(from, to));
    updated = true;
  }
  expect(updated).toBe(true);
  return Buffer.from(zipSync(parts));
}

function updateDocument(original: Buffer, kind: Module) {
  if (kind === 'presentations') return updatePackage(original, 'Milestones', 'Progress');
  if (kind === 'workbooks') return updatePackage(original, '物料清单', '设备清单');
  const data = JSON.parse(original.toString());
  if (kind === 'mind-map') data.sheets[0].root.topic = '发布准备';
  else {
    expect(data.type).toBe('excalidraw');
    data.appState = { ...data.appState, viewBackgroundColor: '#e6f8f1' };
  }
  return Buffer.from(JSON.stringify(data));
}

function expectEditedAttachment(kind: Module, data: string) {
  const bytes = Buffer.from(data, 'base64');
  if (kind === 'boards') expect(JSON.parse(bytes.toString()).appState.viewBackgroundColor).toBe('#e6f8f1');
  else if (kind === 'mind-map') expect(JSON.parse(bytes.toString()).sheets[0].root.topic).toBe('发布准备');
  else {
    const text = kind === 'workbooks' ? '设备清单' : 'Progress';
    expect(Object.entries(unzipSync(bytes)).some(([key, xml]) => key.endsWith('.xml') && strFromU8(xml).includes(text)))
      .toBe(true);
  }
}

async function checkEditorReturn(page: Page, host: Page, mode: Mode, name: string) {
  await launcher(page).click();
  await answer(host, 'links');
  await input(page).fill('接着整理这份文档');
  await panel(page).getByText('出发清单', { exact: true }).first().click();
  const browser = page.locator('.browser-main-page:visible');
  await expect(browser).toContainText('const value = 2;', { timeout: 15_000 });
  await expect(panel(page)).toBeHidden();
  if (mode === 'phone') await pointer(page, browser.locator('.browser-gesture-left'), { touch: true, dx: 118 });
  else await page.getByRole('button', { name: '返回', exact: true }).first().click();
  await expect(input(page)).toHaveValue('接着整理这份文档', { timeout: 15_000 });
  await expect(panel(page)).toContainText(name);
  await expect(panel(page).getByRole('link', { name: /路线说明/ })).toBeVisible();
}

async function checkPendingEdit(page: Page, host: Page, mode: Mode, save: Record<string, unknown>) {
  const deck = page.locator('.presentation-page:visible');
  const name = deck.getByRole('textbox', { name: '文件名' });
  const before = await name.inputValue();
  await name.fill('临时校对稿.pptx');
  await expect(panel(page)).toContainText('临时校对稿');
  await expect(deck.locator('.presentation-bar [role=status]')).toBeVisible();
  expect((await operation(host, 'presentations', save)).status).toBe('unavailable');
  await expect(name).toHaveValue('临时校对稿.pptx');
  await capture(page, mode + '-pending-presentation');
  await name.fill(before);
  await name.press('Enter');
  await expect(deck.locator('.presentation-bar [role=status]')).toBeHidden();
}

async function checkDocument(page: Page, host: Page, mode: Mode, kind: Module) {
  const name = await create(page, mode, kind);
  await capture(page, mode + '-' + kind + '-entry');
  await launcher(page).click();
  await expect(panel(page)).toContainText(name);
  if (kind === 'mind-map') {
    const center = (await editor(page).locator('.me-root .me-tpc').boundingBox())!;
    const chat = (await panel(page).boundingBox())!;
    if (mode === 'phone') expect(center.y + center.height).toBeLessThan(chat.y);
    else expect(chat.x + chat.width).toBeLessThan(center.x);
  }
  if (mode !== 'phone' && (kind === 'workbooks' || kind === 'presentations')) {
    await checkOfficePlacement(page, panel(page), kind, kind === 'presentations' && mode === 'local');
  }
  if (kind === 'workbooks' && mode === 'phone') {
    const bar = (await books.frame(page).locator('.xfb').first().boundingBox())!;
    // Leave room below the formula bar for the column headings and the first rows.
    expect((await panel(page).boundingBox())!.y).toBeGreaterThan(bar.y + bar.height + 64);
  }
  const question = { presentations: '把标题改成 Progress', boards: '把背景改成浅绿色',
    workbooks: '把物料清单改成设备清单', 'mind-map': '把中心主题改成发布准备' }[kind];
  await expect(input(page)).toBeEditable({ timeout: 30_000 });
  await input(page).fill(question);
  await capture(page, mode + '-' + kind + '-draft');
  const files = await send(page, host, question);
  expect(files.map(file => file.discovery?.module)).toEqual([kind]);
  expect(files[0].name).toContain(name);
  const original = await readOriginal(host, kind);
  const data = updateDocument(original, kind);
  const save = { action: 'save', revision: digest(original), data: data.toString('base64') };
  if (kind === 'presentations') await checkPendingEdit(page, host, mode, save);
  expect((await operation(host, kind, save)).status).toBe('saved');
  if (kind === 'mind-map') await expect(editor(page).locator('.me-root .me-tpc')).toHaveText('发布准备');
  if (kind === 'workbooks') await expect.poll(() => books.cells(page, ['A1'])).toEqual(['设备清单']);
  if (kind === 'presentations') {
    if (mode === 'local') await expect(page.locator('.presentation-page')).toHaveAttribute('data-fullscreen', 'true');
    await expect(page.frameLocator('.presentation-page iframe').locator('.pptxv-para:visible')
      .filter({ hasText: 'Progress' }).first()).toBeVisible({ timeout: 35_000 });
  }
  if (kind === 'boards') {
    const board = JSON.parse((await readOriginal(host, kind)).toString());
    expect(board.appState.viewBackgroundColor).toBe('#e6f8f1');
    await boards.ready(page);
  }
  await panel(page).getByRole('button', { name: '关闭', exact: true }).click();
  await expect(launcher(page)).toBeVisible();
  if (kind === 'presentations') await checkSlideImage(page.locator('.presentation-page:visible'));
  await capture(page, mode + '-' + kind + '-saved');
  await checkEditorReturn(page, host, mode, name);
  const next = await followUp(page, host, mode, files[0].discovery!);
  expectEditedAttachment(kind, next[0].data!);
  return 'sent' as const;
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) test.describe(mode + ' document assistant', () => {
  const mobile = mode === 'phone';
  test.use({ hasTouch: true, isMobile: mobile,
    viewport: mobile ? { width: 393, height: 852 } : { width: 1360, height: 890 } });
  test('edits the open note without switching or consuming the main draft', async ({ page }) => {
    test.slow();
    await withChat(page, mode, false, host => noteScenario(page, host, mode));
  });
  test('creates notes from the panel and fits short viewports', async ({ page }) => {
    test.slow();
    await withChat(page, mode, true, async () => {
      await enter(page, mode, '笔记');
      await launcher(page).click();
      await panel(page).getByRole('button', { name: '新建笔记' }).click();
      await expect(input(page)).toHaveAttribute('placeholder', /整理这篇笔记/, { timeout: 32_000 });
      await input(page).fill('起草一份会议纪要');
      await page.setViewportSize(mobile ? { width: 360, height: 410 } : { width: 935, height: 580 });
      const dialog = panel(page);
      await expect(dialog).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeInViewport({ ratio: 1 });
      await expect(dialog.locator('.chat-composer-submit')).toBeInViewport({ ratio: 1 });
      await expect(dialog.locator('.chat-empty h2')).toBeInViewport({ ratio: 1 });
      await expect(input(page)).toHaveValue('起草一份会议纪要');
      await capture(page, mode + '-short-draft');
    });
  });
  test('localizes the open document assistant offline without losing the current draft', async ({ page }) => {
    test.slow();
    await withChat(page, mode, false, async () => {
      await enter(page, mode, '笔记');
      const bundle = page.waitForResponse(response => response.url().endsWith('/assets/notes/editor.js'));
      await notes.create(page);
      // The dev server sets no-store on this packaged script. Replay only its original bytes offline.
      const script = await bundle;
      expect(script.ok()).toBe(true);
      const body = await script.body();
      await page.route(script.url(), route => route.fulfill({ body, contentType: 'text/javascript' }));
      await launcher(page).click();
      await expect(input(page)).toBeEditable({ timeout: 32_000 });
      const draft = '请整理好这份清单';
      await input(page).fill(draft);
      await expect(panel(page).locator('.chat-composer-submit')).toBeEnabled({ timeout: 20_000 });
      await page.context().setOffline(true);
      try {
        for (const language of ['en', 'ja', 'ru', 'zh', 'invalid']) {
          await page.evaluate(value => {
            if (window.remoteGuiFixture) return window.remoteGuiFixture.emitLanguage(value);
            const key = 'codex-switch.web.language.v1';
            localStorage.setItem(key, value);
            window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
          }, language);
          const locale = language === 'invalid' ? 'zh' : language;
          const copy = (key: string) => testText('client.discovery.' + key, {}, locale);
          const dialog = page.getByRole('dialog', { name: copy('assistant'), exact: true });
          await expect(dialog.locator('.chat-empty h2')).toHaveText(copy('ask'));
          await expect(dialog.locator('.chat-empty p')).toHaveText(copy('documentContext'));
          await expect(dialog.locator('header')).toContainText(notes.name);
          const field = dialog.locator('.chat-composer textarea');
          await expect(field).toHaveAttribute('placeholder', copy('exampleNote'));
          await expect(field).toHaveValue(draft);
          const modes = testText('client.notes.writingModes', {}, locale);
          await expect(notes.frame(page).getByRole('button', { name: modes, exact: true })).toBeVisible();
          await expect(notes.body(page)).toContainText(notes.marker);
          if (language !== 'zh' && language !== 'invalid') await capture(page, mode + '-language-' + language);
        }
      } finally { await page.context().setOffline(false); }
    });
  });
  test('keeps drafts and edits isolated when two notes share a name', async ({ page }) => {
    test.slow();
    if (!mobile) await page.setViewportSize({ width: 1030, height: 735 });
    await withChat(page, mode, true, async host => {
      await enter(page, mode, '笔记');
      await notes.create(page);
      await launcher(page).click();
      await expect(input(page)).toBeEditable({ timeout: 30_000 });
      await input(page).fill('保留第一篇的草稿');
      if (mobile) await notes.back(page);
      await page.locator('.notes-add').click();
      await notes.title(page).fill(notes.name);
      await expect(notes.body(page)).not.toContainText(notes.marker);
      await notes.body(page).click({ position: { x: 12, y: 15 } });
      await page.keyboard.insertText('第二篇内容');
      await page.keyboard.press('Control+s');
      await expect(notes.body(page)).toContainText('第二篇内容');
      await expect(input(page)).toHaveValue('');
      const second = await send(page, host, '只整理第二篇');
      expect((await readOriginal(host, 'notes')).toString()).toContain('第二篇内容');
      const secondId = await host.evaluate(() => window.discoveryAgent!.threadId);
      await input(page).fill('第二篇的后续问题');
      if (mobile) {
        await panel(page).getByRole('button', { name: '关闭', exact: true }).click();
        await notes.back(page);
      }
      await notes.rows(page).filter({ hasText: notes.name }).last().click();
      await expect(notes.body(page)).toContainText(notes.marker);
      if (mobile) await launcher(page).click();
      await expect(input(page)).toHaveValue('保留第一篇的草稿');
      await capture(page, mode + '-same-name');
      const first = await send(page, host, '只整理第一篇');
      expect(first[0].discovery!.id).not.toBe(second[0].discovery!.id);
      expect(await host.evaluate(() => window.discoveryAgent!.threadId)).not.toBe(secondId);
      expect((await readOriginal(host, 'notes')).toString()).toContain(notes.marker);
      if (mobile) {
        await panel(page).getByRole('button', { name: '关闭', exact: true }).click();
        await notes.back(page);
      }
      await notes.rows(page).filter({ hasText: notes.name }).first().click();
      await expect(notes.body(page)).toContainText('第二篇内容');
      if (mobile) await launcher(page).click();
      await expect(input(page)).toHaveValue('第二篇的后续问题', { timeout: 25_000 });
      return 'sent';
    });
  });
  test('opens file and website previews in the standalone browser and returns to the editor', async ({ page }) => {
    test.slow();
    await withChat(page, mode, false, async host => {
      await page.route('https://guide.example.test/**', route => route.fulfill({
        contentType: 'text/html; charset=utf-8', body: '<h1>路线说明</h1>',
      }));
      await enter(page, mode, '笔记');
      await notes.create(page);
      await launcher(page).click();
      await send(page, host, '整理出发清单');
      await answer(host);
      const link = panel(page).getByRole('link', { name: /路线说明/ });
      await expect(link).toBeVisible();
      await input(page).fill('继续整理');
      await capture(page, mode + '-answer');
      await checkMenu(page, link, ['独立内置浏览器', '外部浏览器', '复制链接']);
      await capture(page, mode + '-menu');
      await page.keyboard.press('Escape');
      const browser = page.locator('.browser-main-page:visible');
      for (const preview of ['website', 'file', 'image']) {
        if (preview === 'image') {
          const image = panel(page).getByRole('img', { name: '标记图' });
          await checkMenu(page, image, ['在内置浏览器中打开']);
          await capture(page, mode + '-image-menu');
          await page.keyboard.press('Escape');
          await image.click();
        } else if (preview === 'file') await panel(page).getByText('出发清单', { exact: true }).first().click();
        else await link.click();
        await expect(browser).toBeVisible({ timeout: 12_000 });
        await expect(panel(page)).toBeHidden();
        const address = browser.locator('input:visible').first();
        if (preview === 'image') await expect(browser.locator('img[alt="标记图"]:visible')).toBeVisible();
        else if (preview === 'file') {
          await expect(address).toHaveValue(/report\.md/);
          await expect(browser).toContainText('const value = 2;');
        } else {
          await expect(address).toHaveValue(/guide\.example\.test/);
          if (mode === 'phone' || mode === 'web') {
            await expect(browser.frameLocator('iframe:visible').getByText('路线说明')).toBeVisible();
          }
        }
        await capture(page, mode + '-' + preview);
        if (mobile) await pointer(page, browser.locator('.browser-gesture-left'), { touch: true, dx: 118 });
        else await page.getByRole('button', { name: '返回', exact: true }).first().click();
        await expect(input(page)).toHaveValue('继续整理', { timeout: 15_000 });
        await expect(notes.body(page)).toContainText(notes.marker);
        await expect(link).toBeVisible();
      }
      return 'sent';
    });
  });
  test('includes new slides from a never-saved presentation', async ({ page }) => {
    test.slow();
    await withChat(page, mode, false, async host => {
      await enter(page, mode, mobile ? 'PPT' : 'PPT 演示文稿');
      await page.locator('.library-page:visible .notes-add').click();
      const deck = page.locator('.presentation-page:visible');
      await expect(deck.locator('.presentation-save')).toBeEnabled({ timeout: 55_000 });
      const frame = deck.frameLocator('iframe');
      const compact = await frame.getByRole('button', { name: '幻灯片', exact: true }).first().isVisible();
      if (compact) {
        for (const name of ['插入', '文本框']) {
          const button = frame.getByRole('button', { name, exact: true }).first();
          if (mobile) await button.tap();
          else await button.click();
        }
        await expect(frame.locator('[contenteditable=true]:visible')).toBeVisible();
        await page.keyboard.insertText('项目评审安排');
        await deck.locator('.presentation-bar input').focus();
      } else await frame.getByRole('button', { name: '新建幻灯片', exact: true }).first().click();
      await expect(deck.locator('.presentation-bar [role=status]')).toBeVisible();
      await launcher(page).click();
      await expect(input(page)).toBeEditable({ timeout: 30_000 });
      await send(page, host, '帮我整理刚才添加的内容');
      const parts = unzipSync(await readOriginal(host, 'presentations'));
      const slides = Object.keys(parts).filter(key => /^ppt\/slides\/slide\d+\.xml$/.test(key));
      if (compact) expect(strFromU8(parts[slides[0]])).toContain('项目评审安排');
      else expect(slides).toHaveLength(2);
      await expect(deck.locator('.presentation-bar [role=status]')).toBeHidden();
      await panel(page).getByRole('button', { name: '关闭', exact: true }).click();
      await capture(page, mode + '-new-presentation');
      return 'sent';
    });
  });
  for (const kind of modules) test('binds and updates ' + kind + ' in place', async ({ page }) => {
    test.slow();
    await withChat(page, mode, kind === 'boards' || kind === 'presentations',
      host => checkDocument(page, host, mode, kind));
  });
});
