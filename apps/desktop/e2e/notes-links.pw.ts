import { devices, expect, test, webkit, type Page } from '@playwright/test';
import { desktopVisits } from './browser-visits';
import { body, capture, Directory, frame, startNotes, switchMode, title, visit, type Mode } from './notes-support';

const address = 'https://docs.example.org/notes?a=1&a=2#code';
const browser = (page: Page) => page.locator('.browser-main-page:visible');
const markdown = [
  '查看[**使用说明**](' + address + ' "说明")。',
  'https://docs.example.org/plain',
  '[帮助][docs]',
  '[docs]: https://docs.example.org/reference',
].join('\n\n') + '\n';

async function setup(page: Page, mode: Mode) {
  const dark = mode === 'remote' || mode === 'phone';
  if (mode === 'phone') await page.setViewportSize({ width: 393, height: 810 });
  if (mode === 'remote') await page.setViewportSize({ width: 994, height: 732 });
  const visits: string[] = [];
  await page.route('https://docs.example.org/**', route => {
    if (!route.request().isNavigationRequest()) return route.abort();
    visits.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>Notes</title><h1>Notes</h1><p id="code">Code</p>' });
  });
  await startNotes(page, { mode, cloud: new Directory(), dark, size: dark ? 18 : 14 });
  await visit(page, mode);
  await page.locator('.notes-add').click();
  await title(page).fill('开发笔记');
  await body(page).click();
  await switchMode(page, 'sv', mode === 'phone');
  await frame(page).locator('.vditor-sv').fill(markdown);
  await switchMode(page, 'ir', mode === 'phone');
  await expect(body(page).locator('.vditor-ir__link')).toHaveText('使用说明');
  return mode === 'local' || mode === 'remote' ? desktopVisits(page) : visits;
}

async function returnToNote(page: Page, mobile: boolean) {
  if (mobile) {
    const edge = (await page.locator('.browser-gesture-left:visible').boundingBox())!;
    await page.mouse.move(edge.x + 1, edge.y + edge.height / 2);
    await page.mouse.down();
    await page.mouse.move(edge.x + 95, edge.y + edge.height / 2, { steps: 5 });
    await page.mouse.up();
  } else await page.getByRole('button', { name: '返回', exact: true }).first().click({ timeout: 5000 });
  await expect(browser(page)).toHaveCount(0);
  await expect(title(page)).toHaveValue('开发笔记');
}

async function opened(page: Page, url: string) {
  await expect(browser(page).getByLabel('页面地址', { exact: true })).toHaveValue(url);
  expect(page.context().pages()).toHaveLength(1);
}

test.use({ hasTouch: true });
for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' follows a link in the built-in browser and returns to the same note', async ({ page }) => {
    const visits = await setup(page, mode);
    const mobile = mode === 'phone';
    const link = body(page).locator('.vditor-ir__link');
    await capture(page, 'links-' + mode + '-note');
    expect(visits).toEqual([]);
    if (mobile) await link.tap();
    else await link.click();
    await opened(page, address);
    if (mobile) await expect(browser(page).locator('.browser-tab-count')).toHaveText('1');
    else await expect(page.locator('.pm-browser-tab:visible')).toHaveCount(1);
    if (mobile || mode === 'web') {
      await expect(browser(page).locator('iframe[data-browser-frame]:visible')).toHaveAttribute('src', address);
      await expect.poll(() => visits).toEqual([address.split('#')[0]]);
    } else await expect.poll(() => visits).toContain(address);
    await capture(page, 'links-' + mode + '-browser');
    await returnToNote(page, mobile);
    await expect(link).toHaveText('使用说明');
    await capture(page, 'links-' + mode + '-back');
    await switchMode(page, 'sv');
    await expect(frame(page).locator('.vditor-sv')).toHaveValue(markdown);
  });
}

test('plain links, references, rich text and split preview open their destinations once', async ({ page }) => {
  await setup(page, 'web');
  let count = 0;
  const check = async (url: string) => {
    await opened(page, url);
    await expect(page.locator('.pm-browser-tab:visible')).toHaveCount(++count);
    await returnToNote(page, false);
  };
  const plain = body(page).getByText('https://docs.example.org/plain', { exact: true });
  // A Vditor undo bookmark can divide a text run at the caret.
  await plain.evaluate(el => (el.firstChild as Text).splitText(12));
  await plain.click({ position: { x: 20, y: 8 } });
  await check('https://docs.example.org/plain');
  await body(page).locator('[data-type=link-ref]').click();
  await check('https://docs.example.org/reference');
  await switchMode(page, 'wysiwyg');
  await frame(page).locator('.vditor-wysiwyg a strong').click();
  await check(address);
  await switchMode(page, 'sv');
  await frame(page).locator('.vditor-preview a strong').click();
  await check(address);
});

test('clicks outside a link, inside code or on a disabled URL cannot navigate', async ({ page }) => {
  const visits = await setup(page, 'web');
  const editor = body(page);
  await editor.locator('.vditor-ir__link').evaluate(el => (el as HTMLElement).click());
  await editor.locator('p').nth(1).click({ position: { x: 430, y: 5 } });
  await switchMode(page, 'sv');
  await frame(page).locator('.vditor-sv').fill([
    '[本地文件](file:///test.md)', '`' + address + '`', '```js\n' + address + '\n```',
  ].join('\n\n'));
  await switchMode(page, 'ir');
  await editor.getByText('本地文件', { exact: true }).click();
  await editor.locator('p code').click();
  await editor.locator('.vditor-ir__preview').click();
  await editor.locator('.vditor-ir__marker--pre > code').click({ position: { x: 28, y: 22 } });
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(editor.locator('.vditor-ir__marker--pre > code')).toContainText(address + '!');
  expect(visits).toEqual([]);
  await expect(browser(page)).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(1);
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit opens links by touch', async () => {
  const engine = await webkit.launch();
  try {
    const page = await engine.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await setup(page, 'phone');
    await body(page).locator('.vditor-ir__link').tap();
    await opened(page, address);
    await capture(page, 'links-webkit-browser');
    await returnToNote(page, true);
    await capture(page, 'links-webkit-back');
  } finally { await engine.close(); }
});
