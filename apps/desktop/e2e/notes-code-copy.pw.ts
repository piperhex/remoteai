import { devices, expect, test, webkit, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { capture, frame, switchMode, type Mode } from './notes-support';
import { readNote, recordCodeCopies, source } from './notes-reading-support';

test.use({ hasTouch: true, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

const block = ['if (a < b && b > 0) {', '  console.log("河畔书店 → 🌿");', '', '  stop();', '}'].join('\n');
const markdown = ['# 示例', '', '```js', block, '```', '', '```', 'second', '```', ''].join('\n');

async function checkCopies(page: Page, mode: Mode, label: string) {
  const phone = mode === 'phone';
  const dark = phone || mode === 'remote';
  const copies = await recordCodeCopies(page);
  const verify = await readNote(page, { mode, dark, size: dark ? 18 : 14, markdown });
  const editor = frame(page);
  const buttons = editor.getByRole('button', { name: '复制代码', exact: true });
  await expect(buttons).toHaveCount(2);
  const tip = editor.locator('.vditor-tip__content');
  const policy = await buttons.first().evaluateHandle(() => {
    const blocked: string[] = [];
    document.addEventListener('securitypolicyviolation', event => blocked.push(event.violatedDirective));
    return blocked;
  });
  await expect(buttons.first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  if (phone) await buttons.first().tap();
  else await buttons.first().click();
  await expect(tip).toHaveText('已复制');
  expect(await copies()).toEqual([block]);
  await capture(page, label + '-ir', true);
  await switchMode(page, 'wysiwyg', phone);
  if (phone) await buttons.last().tap();
  else await buttons.last().press('Enter');
  await expect.poll(copies).toEqual([block, 'second']);
  await capture(page, label + '-rich', true);
  await switchMode(page, 'sv', phone);
  if (phone) await buttons.first().tap();
  else await buttons.first().press('Space');
  await expect.poll(copies).toEqual([block, 'second', block]);
  await capture(page, label + '-split', true);
  await expect(source(page)).toHaveValue(markdown);
  expect(await policy.jsonValue()).toEqual([]);
  verify();
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' copies only the requested code block in all three views under the note policy', async ({ page }) => {
    await checkCopies(page, mode, 'copy-code-' + mode);
  });
}

if (process.env.NOTES_WEBKIT) test('iPhone WebKit copies the selected code block by touch', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN' });
    await checkCopies(page, 'phone', 'copy-code-webkit');
  } finally { await browser.close(); }
});

test('a failed write never claims to have copied the code or changes the note', async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied'); } } });
    document.execCommand = () => false;
  });
  const verify = await readNote(page, { mode: 'local', markdown });
  const editor = frame(page);
  await editor.getByRole('button', { name: '复制代码' }).first().click();
  await expect(editor.locator('.vditor-tip__content')).toHaveText('复制失败，请选中文字后复制。');
  await capture(page, 'copy-code-error', true);
  verify();
});
