import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testText } from '../../../scripts/i18n-fixture.mjs';

async function contextMenu(target: Locator, touch: boolean) {
  if (!touch) return target.click({ button: 'right' });
  await target.scrollIntoViewIfNeeded();
  const page = target.page();
  // The menu cancels a pending long press on scroll. Wait for the last scroll event first.
  await target.evaluate(element => new Promise<void>(resolve => {
    element.scrollIntoView({ block: 'center', behavior: 'instant' });
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  const box = (await target.boundingBox())!;
  const position = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  expect(await target.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), position)).toBe(true);
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [position] });
    await expect(page.getByRole('menuitem').first()).toBeVisible();
  } finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  }
}

async function checkEffectLanguages(page: Page) {
  const dialog = page.locator('.git-file-action-dialog');
  for (const language of ['en', 'ru', 'ja', 'unsupported', 'zh']) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key }));
    }, language);
    const locale = language === 'unsupported' ? 'zh' : language;
    await expect(dialog.locator('.git-delete-effect')).toHaveText([
      testText('client.gitStaging.deleteUnstage', {}, locale), testText('client.gitStaging.deleteKeep', {}, locale),
    ]);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
}

function deletionControls(page: Page, info: TestInfo, label: string, phone: boolean) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: '删除文件', exact: true });
  const menu = (name: string) => page.getByRole('menuitem', { name, exact: true });
  const rows = dialog.locator('li');
  const capture = async (state: string) => {
    if (state.endsWith('-confirm')) {
      await button('确认删除').click({ trial: true });
      await expect(dialog).toHaveCSS('opacity', '1');
    }
    await page.screenshot({
      path: info.outputPath(`${label}-${state}.png`), animations: 'disabled', caret: 'initial',
    });
  };
  // A small viewport mounts only the visible part of the file tree.
  const scrollTree = (fraction: number) => page.getByRole('tree').evaluate((el, value) => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) * value;
  }, fraction);
  return { page, phone, button, dialog, menu, rows, capture, scrollTree };
}

async function checkFolder({ page, phone, button, dialog, menu, rows, capture }: ReturnType<typeof deletionControls>) {
  const folder = button('展开或收起 docs');
  await expect(button('查看 docs/guide.md')).toBeVisible();
  await folder.click();
  await contextMenu(folder, phone);
  const deleteFolder = menu('删除文件夹内改动文件');
  // The dropdown mounts offscreen while it measures the available space.
  await deleteFolder.click({ trial: true });
  await expect(deleteFolder).toBeInViewport();
  await expect(page.locator('.git-file-context-menu:visible')).toHaveCSS('opacity', '1');
  await capture('folder-menu');
  await deleteFolder.click();
  await expect(rows).toHaveText(['docs/guide.md将同时取消暂存', 'docs/manual.md将保留暂存版本']);
  expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(400);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture('folder-confirm');
  await checkEffectLanguages(page);
  await button('取消').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('body')).not.toHaveAttribute('data-file-action');
  await folder.click();
}

async function checkFiles(controls: ReturnType<typeof deletionControls>) {
  const { page, phone, button, dialog, menu, rows, capture, scrollTree } = controls;
  await contextMenu(button('查看 docs/guide.md'), phone);
  await menu('删除文件').click();
  await expect(rows).toHaveText(['docs/guide.md将同时取消暂存']);
  await capture('added-confirm');
  await button('确认删除').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-file-action', 'deleteAndUnstageAdded');
  await expect(page.getByRole('tab', { name: '提交', exact: true })).toHaveAccessibleDescription('4 个文件');
  await scrollTree(0.5);
  await expect(button('查看 docs/guide.md')).toHaveCount(0);
  await expect(button('查看 docs/manual.md')).toBeVisible();
  await capture('added-removed');
  await scrollTree(0.8);
  await contextMenu(button('查看 draft.md'), phone);
  await menu('删除文件').click();
  await expect(rows).toHaveText(['draft.md将保留暂存版本']);
  await capture('edited-confirm');
  await button('确认删除').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-file-action', 'delete');
  await scrollTree(0.8);
  await expect(button('查看 draft.md').locator('.git-status')).toHaveText('AD');
  await capture('edited-kept');
  await scrollTree(1);
  await contextMenu(button('查看 notes.txt'), phone);
  await menu('删除文件').click();
  await expect(rows).toHaveText(['notes.txt']);
  await expect(dialog.locator('.git-delete-effect')).toHaveCount(0);
  await button('确认删除').click();
  await expect(page.getByRole('tab', { name: '提交', exact: true })).toHaveAccessibleDescription('3 个文件');
  await scrollTree(1);
  await expect(button('查看 notes.txt')).toHaveCount(0);
  await expect(button('查看 draft.md').locator('.git-status')).toHaveText('AD');
}

/** The UI is live. The test host holds disposable file states for every platform. */
export async function checkGitDeletion(page: Page, info: TestInfo, mode: 'local' | 'remote' | 'web' | 'phone',
  enlarged: boolean) {
  const phone = mode === 'phone';
  const label = mode + (enlarged ? '-dark-large' : '-light-default');
  const font = enlarged ? (phone ? 18 : 20) : 14;
  await page.setViewportSize(phone ? { width: 393, height: 873 } : { width: enlarged ? 720 : 1240, height: 900 });
  const params = new URLSearchParams({ mode: phone ? 'web' : mode, deletion: '1', font: String(font) });
  if (enlarged) params.set('dark', '1');
  if (phone) params.set('phone', '1');
  await page.goto('e2e/git-update.html?' + params);
  const controls = deletionControls(page, info, label, phone);
  await checkFolder(controls);
  await checkFiles(controls);
}
