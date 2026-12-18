import { devices, expect, test, webkit, type Page } from '@playwright/test';
import { body, capture, Directory, frame, startNotes, switchMode, title, visit, type Mode } from './notes-support';

const menu = (page: Page) => frame(page).locator('.vditor-content > .vditor-hint');
const language = (page: Page) => body(page).locator('[data-type=code-block-info]');
const selected = (page: Page) => menu(page).locator('button[aria-current=true]');

async function openEditor(page: Page, mode: Mode, dark = mode === 'remote' || mode === 'phone') {
  if (mode === 'phone') await page.setViewportSize({ width: 393, height: 810 });
  if (mode === 'remote') await page.setViewportSize({ width: 994, height: 732 });
  await startNotes(page, { mode, dark, size: dark ? 18 : 14, cloud: new Directory() });
  await visit(page, mode);
  await page.locator('.notes-add').click();
  await title(page).fill('代码示例');
  await body(page).click();
}

async function chooseLanguage(page: Page, label: string) {
  await page.keyboard.type('```java');
  await expect(menu(page).locator('button')).toHaveText(['java', 'javascript']);
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toHaveText('javascript');
  await page.keyboard.press('ArrowUp');
  await expect(selected(page)).toHaveText('java');
  await page.keyboard.press('ArrowUp');
  await expect(selected(page)).toHaveText('javascript');
  await expect(language(page)).toHaveText(/java$/);
  await capture(page, 'language-' + label + '-selected', true);
  await page.keyboard.press('Enter');
  await expect(menu(page)).toBeHidden();
  await expect(language(page)).toContainText('javascript');
  await page.keyboard.type('const answer = 42');
  await expect(body(page).locator('.vditor-ir__marker--pre code.language-javascript')).toContainText('const answer');
  await capture(page, 'language-' + label + '-confirmed', true);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' picks the code fence language with arrow keys and Enter', async ({ page }) => {
    await openEditor(page, mode);
    await chooseLanguage(page, mode);
    await switchMode(page, 'sv');
    await expect(frame(page).locator('.vditor-sv')).toHaveValue('```javascript\nconst answer = 42\n```\n');
  });
}

test('a single filtered language stays selectable after composition', async ({ page }) => {
  await openEditor(page, 'local');
  await page.keyboard.type('```java');
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.imeSetComposition', { text: 's', selectionStart: 1, selectionEnd: 1 });
    await body(page).dispatchEvent('keydown', { key: 'ArrowDown', isComposing: true });
    await expect(selected(page)).toHaveCount(0);
    await session.send('Input.insertText', { text: 's' });
  } finally { await session.detach(); }
  await expect(menu(page).locator('button')).toHaveText(['javascript']);
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toHaveText('javascript');
  await body(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(selected(page)).toBeVisible();
  await capture(page, 'language-local-single', true);
  await page.keyboard.press('Enter');
  await expect(menu(page)).toBeHidden();
  await expect(language(page)).toContainText('javascript');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本');
  await visit(page, 'local');
  await expect(language(page)).toContainText('javascript');
});

test('Escape keeps the typed language and returns Enter and arrows to the code', async ({ page }) => {
  await openEditor(page, 'web');
  await page.keyboard.type('```java');
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toHaveText('javascript');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await page.keyboard.press('Enter');
  await page.keyboard.type('first');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Home');
  await page.keyboard.type('// ');
  await switchMode(page, 'sv');
  await expect(frame(page).locator('.vditor-sv')).toHaveValue('```java\n// first\nsecond\n```\n');
});

test('modified arrows leave language suggestions available for mouse selection', async ({ page }) => {
  await openEditor(page, 'web');
  await page.keyboard.type('```java');
  const ignored = [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { keyCode: 229 }];
  for (const properties of ignored) {
    await body(page).dispatchEvent('keydown', { key: 'ArrowDown', ...properties });
    await expect(selected(page)).toHaveCount(0);
  }
  await menu(page).getByRole('button', { name: 'javascript' }).click();
  await expect(menu(page)).toBeHidden();
  await expect(language(page)).toContainText('javascript');
});

test('Enter preserves an empty language and typing again clears a keyboard choice', async ({ page }) => {
  await openEditor(page, 'local');
  await page.keyboard.type('```');
  await page.keyboard.press('Enter');
  await page.keyboard.type('plain');
  await switchMode(page, 'sv');
  await expect(frame(page).locator('.vditor-sv')).toHaveValue('```\nplain\n```\n');
  await frame(page).locator('.vditor-sv').fill('');
  await switchMode(page, 'ir');
  await body(page).click();
  await page.keyboard.type('```java');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('s');
  await expect(menu(page).locator('button')).toHaveText(['javascript']);
  await expect(selected(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.keyboard.type('custom');
  await switchMode(page, 'sv');
  await expect(frame(page).locator('.vditor-sv')).toHaveValue('```javas\ncustom\n```\n');
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit supports code language selection', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await openEditor(page, 'phone', false);
    await chooseLanguage(page, 'webkit');
  } finally { await browser.close(); }
});
