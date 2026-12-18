import { expect, type Page } from '@playwright/test';
import type { LibraryTree } from '../../../shared/library/tree';
import { cloudStorage, enterDiscovery, preferences, startDesktop, startWeb,
  waitForFiles } from './mind-map-support';
import { MapCatalog } from './mind-map-catalog';
import { Directory, startLibrary, type Mode } from './replica-support';
import { button } from './library-gestures';

export const tools = {
  boards: { title: '画板', create: '新建画板', name: '展台布局' },
  workbooks: { title: '表格', create: '新建工作簿', name: '工作簿1' },
  'mind-map': { title: '思维导图', create: '新建导图', name: '春季发布计划' },
};
export type Kind = keyof typeof tools;
export const top = '项目资料', child = '春季发布会', other = '归档';

export const createAccount = () => ({
  boards: new Directory(), workbooks: new Directory(), 'mind-map': new MapCatalog(),
});
export type LibraryAccount = ReturnType<typeof createAccount>;
interface Options { mode: Mode; dark: boolean; size?: number; tree?: LibraryTree; account?: LibraryAccount }

export async function setup(page: Page, kind: Kind, options: Options) {
  const { mode, dark, size = dark ? 18 : 14, tree, account = createAccount() } = options;
  if (kind !== 'mind-map') {
    const cloud = account[kind];
    cloud.tree = tree ?? cloud.tree ?? { revision: 0, placements: [], folders: [] };
    await startLibrary(kind, page, { mode, cloud, size, dark });
    return () => cloud.tree!;
  }
  const cloud = account[kind];
  if (tree) cloud.tree = tree;
  await preferences(page, size, dark);
  if (mode === 'local' || mode === 'remote') await startDesktop(page, cloudStorage(cloud), () => ({}));
  else await startWeb(page, cloudStorage(cloud));
  return () => cloud.tree;
}

export async function visit(page: Page, kind: Kind, mode: Mode) {
  await enterDiscovery(page, mode);
  await button(page, tools[kind].title).click();
  if (kind === 'mind-map') await waitForFiles(page);
  await expect(page.locator('.notes-library .notes-add')).toBeEnabled({ timeout: 20_000 });
}
