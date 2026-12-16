import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  back, body, capture, create, Directory, entry, expectNoteInsets, frame, name, rows,
  startNotes, switchMode, title, visit, type Mode,
} from './notes-support';

const markdown = [
  '## 湖畔散步', '', '周六早上九点，在**南门**集合，沿湖边的小路去 *观景台*。', '',
  '### 随身物品', '', '- [x] 相机和备用电池', '- [ ] 水和野餐垫', '- [ ] ~~雨伞~~ 换成轻便雨衣', '',
  '### 路线', '', '1. 沿木栈道往北走，在荷花池拍照。', '2. 到湖边咖啡馆休息。', '3. 从西门坐车回家。', '',
  '> 午后如果下雨，就提前去咖啡馆。', '',
].join('\n');

async function checkTabState(page: Page, mode: Mode, source: Locator) {
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ ...viewport, height: 440 });
  const state = await source.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(12, 18);
    el.scrollTop = 110;
    return [el.scrollTop, el.selectionStart, el.selectionEnd];
  });
  expect(state[0]).toBeGreaterThan(0);
  if (mode === 'phone') await page.getByRole('tab', { name: '发现' }).tap();
  else await page.locator(mode === 'web' ? '.desktop-sidebar' : '.app-sidebar')
    .getByRole('button', { name: '发现', exact: true }).click();
  await expect(page.locator('.notes-page')).toBeHidden();
  await entry(page).click();
  await expect(title(page)).toHaveValue(name);
  await expect(source).toHaveValue(markdown);
  expect(await source.evaluate((el: HTMLTextAreaElement) => [el.scrollTop, el.selectionStart, el.selectionEnd]))
    .toEqual(state);
  await page.setViewportSize(viewport);
}

test.use({ hasTouch: true });
for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' retains the open editor on tab switches and resumes its mode offline', async ({ page }) => {
    const phone = mode === 'phone';
    await page.setViewportSize(phone ? { width: 393, height: 810 } : { width: 2280, height: 980 });
    const cloud = new Directory();
    const storage = await startNotes(page, { mode, cloud, dark: mode === 'remote' });
    await visit(page, mode);
    await create(page);
    const nextVersion = cloud.puts.length + 1;
    await expectNoteInsets(page);
    await switchMode(page, 'sv', phone);
    const source = frame(page).locator('.vditor-sv');
    await source.fill(markdown);
    await source.press('Control+s');
    await source.press('Control+Home');
    await expect(page.locator('.notes-status')).toContainText('版本 ' + nextVersion);
    await expect(frame(page).locator('.vditor-preview strong')).toHaveText('南门');
    await expectNoteInsets(page);
    await capture(page, mode + '-wide-source');
    await checkTabState(page, mode, source);
    storage.offline = true;
    await visit(page, mode);
    await expect(title(page)).toHaveValue(name);
    await expect(source).toHaveValue(markdown);
    await expect(page.locator('.notes-notice')).toContainText('暂时无法同步');
    await expect(frame(page).locator('.vditor-preview strong')).toHaveText('南门');
    await capture(page, mode + '-restored-source');
    if (phone) await switchMode(page, 'wysiwyg', true);
    else await source.press('Control+Alt+Digit7');
    await expect(frame(page).locator('.vditor-wysiwyg')).toBeVisible();
    await expectNoteInsets(page);
    await back(page);
    await visit(page, mode);
    await expect(title(page)).toHaveCount(0);
    await rows(page).first().click();
    await expect(frame(page).locator('.vditor-wysiwyg')).toContainText('南门');
    await capture(page, mode + '-restored-wysiwyg');
    await switchMode(page, 'ir', phone);
    await expect(body(page)).toContainText('南门');
    expect(cloud.puts).toHaveLength(nextVersion);
  });
}
