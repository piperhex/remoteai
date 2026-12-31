import { expect, type Page } from '@playwright/test';
import { body, Directory, frame, startNotes, sync, visit, type Mode } from './notes-support';

export const walk = [
  '# 城市漫步手记', '',
  '今天沿着河岸走，**带上相机**，在桥下等一束好光。按 `F` 可以快速对焦。', '',
  '## 早上的路线', '',
  '- [x] 看日出，记录水面的倒影', '- [ ] 到书店挑一本散文集', '- [ ] 在河边写下新想法', '',
  '> 清晨的雾散了，远处传来第一声船笛。', '',
  '## 行程安排', '',
  '| 时间 | 地点 | 备注 |', '| :--- | :--- | :--- |', '| 07:30 | 老码头 | 拍街景 |',
  '| 09:00 | 河畔书店 | 喝一杯咖啡 |', '',
  '### 路上随想', '',
  '把散步当成一次小旅行。**放慢脚步**，也许更容易看见平常错过的细节。', '',
  '```js', 'const stops = ["老码头", "河畔书店"]', 'console.log(stops.join(" → "))', '```', '',
  '## 返程', '', '下一次，沿河往西走。',
].join('\n');

export const outline = (page: Page) => frame(page).getByRole('button', { name: '大纲', exact: true });
export const list = (page: Page) => frame(page).locator('.note-outline-list');
export const stats = (page: Page) => frame(page).getByRole('button', { name: '字数统计' });
export const writing = (page: Page) => frame(page).getByRole('button', { name: '写作模式' });
export const source = (page: Page) => frame(page).locator('.vditor-sv');
export const rich = (page: Page) => frame(page).locator('.vditor-wysiwyg [contenteditable=true]').first();
export const preview = (page: Page) => frame(page).locator('.vditor-preview');

export async function recordCodeCopies(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const copies: string[] = [];
    Reflect.set(window, 'noteCodeCopies', copies);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { copies.push(text); } },
    });
  });
  return () => page.evaluate(() => Reflect.get(window, 'noteCodeCopies') as string[]);
}

export async function importReadingSample(page: Page, title: string, markdown: string) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入 Markdown' }).click();
  await (await chooser).setFiles({ name: title + '.md', buffer: Buffer.from(markdown), mimeType: 'text/markdown' });
  await expect(page.locator('.notes-name')).toHaveValue(title);
  await expect(body(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.notes-status')).toContainText('本机副本', { timeout: 10_000 });
}

interface ReadingSetup {
  mode: Mode;
  dark?: boolean;
  size?: number;
  markdown?: string;
  width?: number;
  offline?: boolean;
  desktopEvents?: boolean;
}

export async function readNote(page: Page, settings: ReadingSetup) {
  const { mode, dark = false, size = 14, markdown = walk, width } = settings;
  const cloud = new Directory();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize(mode === 'phone' ? { width: width ?? 393, height: 810 }
    : { width: width ?? 1360, height: 890 });
  // The account host also listens for Tauri events such as a language change from Settings.
  const accountHost = settings.desktopEvents ? () => undefined : undefined;
  const storage = await startNotes(page, { mode, dark, size, cloud, accountHost });
  await visit(page, mode);
  await importReadingSample(page, '散步', markdown);
  const writes = cloud.puts.length;
  if (settings.offline) {
    storage.offline = true;
    await sync(page);
    await expect(page.locator('.notes-notice')).toContainText('暂时无法同步');
  }
  return () => {
    expect(cloud.puts).toHaveLength(writes);
    expect(errors).toEqual([]);
  };
}

export function chapters(count: number) {
  return Array.from({ length: count }, (_, index) => [
    '## 第 ' + (index + 1) + ' 站 · 河畔书店', '', '窗前的光线正好，翻开手里的书。', '',
    '沿着河岸继续向前，经过小桥时，正好看到远处的白帆。', '',
  ].join('\n')).join('\n');
}
