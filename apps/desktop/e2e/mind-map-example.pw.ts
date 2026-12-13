import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { captures, editTitle, editor, enter, preferences, screenshot } from './mind-map-support';

async function rename(page: Page, title: string) {
  const map = editor(page);
  await map.locator('[data-action=sheetMenu]').click();
  await map.locator('#menu [data-action=rename]').click();
  await map.locator('#modal input').fill(title);
  await map.locator('#modal .primary').click();
}

async function createExample(page: Page) {
  const map = editor(page);
  await map.locator('#templates [data-layout=both]').click();
  await editTitle(page, '常用操作');
  const labels = ['Tab 新增子主题', 'Enter 新增同级', 'Ctrl + 0 适应画布', '右键或长按打开菜单'];
  for (const [index, label] of labels.entries()) {
    await map.locator('.me-main .me-tpc').nth(index).click();
    await editTitle(page, label);
  }
  await rename(page, '操作速查');
  await map.locator('[data-action=newSheet]').click();
  await map.locator('#menu [data-action=importOutline]').click();
  await map.locator('#modal textarea').fill([
    '新产品发布', '  确认目标', '    用户访谈', '    验收标准', '  拆解方案', '    交互原型', '    研发排期',
    '  联调测试', '    桌面与移动端', '    异常与恢复', '  上线复盘', '    发布说明', '    收集反馈',
  ].join('\n'));
  await map.locator('#modal .primary').click();
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(12);
  const branches = map.locator('.rhs > .me-wrapper > .me-parent > .me-tpc');
  await branches.first().click();
  await branches.nth(1).click({ modifiers: ['Control'] });
  await map.locator('#summary').click();
  await map.locator('#modal [name=label]').fill('方案评审');
  await map.locator('#modal .primary').click();
  await map.locator('.svg-label[data-type=summary]').click();
  await map.locator('#properties [data-action=add]').click();
  await map.locator('#input-box').fill('确认范围');
  await page.keyboard.press('Enter');
  await branches.nth(2).click();
  await map.locator('#task').click();
  await map.locator('#modal [name=progress]').fill('60');
  await map.locator('#modal .primary').click();
  await map.locator('.me-root .me-tpc').click();
  await map.locator('#fit').click();
  await expect(map.locator('#status')).toHaveText('已保存到本机');
}

test('creates a multi-sheet project from an outline and restores the active sheet and task from the export',
  async ({ page }) => {
    await preferences(page, 14, false);
    const map = await enter(page, 'local');
    await createExample(page);
    await mkdir(captures, { recursive: true });
    await screenshot(page, 'local-plan');
    await map.locator('.me-root .me-tpc').click();
    await expect(map.locator('.topic-toolbar')).toBeVisible();
    await screenshot(page, 'local-quick-tools');
    await map.locator('.topic-toolbar [data-action=note]').click();
    await map.locator('#modal textarea').fill('完成联调后复核验收标准。');
    await map.locator('#modal .primary').click();
    const path = captures + 'RemoteAI-Launch.xmind';
    await map.locator('#export').click();
    const [download] = await Promise.all([page.waitForEvent('download'),
      map.locator('#modal [data-action=exportXmind]').click()]);
    await download.saveAs(path);
    await map.locator('[data-action=newSheet]').click();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'),
      map.locator('#menu [data-action=importXmind]').click()]);
    await picker.setFiles(path);
    await expect(map.locator('#modal li')).toHaveText(['操作速查', '新产品发布']);
    await map.locator('#modal .primary').click();
    await expect(map.locator('#sheets button')).toHaveCount(4);
    await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('新产品发布 2');
    await expect(map.locator('.summary-child')).toHaveText('确认范围');
    await expect(map.locator('.me-root .icons')).toContainText('✎');
    await expect(map.locator('.me-tpc .tags')).toContainText('60%');
    await screenshot(page, 'local-plan-imported');
  });
