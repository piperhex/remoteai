import { expect, type Page } from '@playwright/test';
import { HookFixture, local, remote, reviews, type Mode } from './webhooks-fixture';
import { button, checkFormScrollbar, chooseComputer, computerSelect, dialog, open, panel, shot } from './webhooks-ui';

const send = (page: Page) => button(dialog(page), '确认发送');
const editor = (page: Page) => dialog(page).getByRole('textbox', { name: '消息内容' });
const option = (page: Page, text: string) => page.getByRole('option').filter({ hasText: text });
const localProject = 'C:\\Code\\remoteai';
const edited = '请只核对评审结论，保留原有的测试。';
export const projectSelect = (page: Page) => dialog(page).getByRole('combobox', { name: '项目', exact: true });

export async function chooseProject(page: Page, name: string) {
  await projectSelect(page).press('Enter');
  await page.getByRole('option').filter({ hasText: name }).click();
  await expect(projectSelect(page)).toHaveAttribute('aria-expanded', 'false');
}

export async function checkAppendTarget(page: Page, mode: Mode) {
  const fixture = new HookFixture();
  fixture.create(remote, 'Dot', reviews);
  fixture.receive();
  await open(page, mode, fixture);
  const root = panel(page);
  const modal = dialog(page);
  await button(root, '追加到对话').click();
  await expect(computerSelect(page)).toContainText('Office PC');
  await expect(modal.locator('code')).toHaveText(reviews);
  await editor(page).fill(edited);
  await modal.getByText('改进合并请求的检查流程').click();
  await expect(send(page)).toBeEnabled();
  await chooseProject(page, '空项目');
  await expect(modal.getByText('未找到对话')).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await shot(page, mode + '-forward-empty');
  await chooseProject(page, '全部项目');
  await modal.getByPlaceholder('搜索对话').fill('同步');
  await modal.getByText('同步服务的异常处理').click();
  await expect(send(page)).toBeEnabled();
  await chooseComputer(page, 'Studio PC');
  await expect(modal.getByPlaceholder('搜索对话')).toHaveValue('');
  await expect(modal.getByText('整理反馈')).toBeVisible();
  await expect(modal.getByText('同步服务的异常处理')).toHaveCount(0);
  await expect(send(page)).toBeDisabled();
  await chooseProject(page, '远程助手');
  await expect(modal.getByText('整理反馈')).toHaveCount(0);
  await modal.getByText('更新使用指南').click();
  await expect(editor(page)).toHaveValue(edited);
  await shot(page, mode + '-forward-append');
  await send(page).click();
  await expect(root.getByText('已发送到对话')).toBeVisible();
  await expect(root.getByRole('article')).toContainText('Studio PC');
  expect(fixture.requests.filter(input => input.action.startsWith('forward'))).toEqual([{
    action: 'forwardTo', id: fixture.messages[0].id, deviceId: local, cwd: localProject,
    message: edited, threadId: 'local-1',
  }]);
  expect(fixture.hooks[0]).toMatchObject({ deviceId: remote, defaultCwd: reviews });
  await shot(page, mode + '-forward-sent');
}

export async function checkCreateTarget(page: Page, mode: Mode) {
  const fixture = new HookFixture();
  fixture.create(local, 'Dot', localProject);
  fixture.receive();
  fixture.inactive.add(local);
  fixture.projectPageSize = 1;
  await open(page, mode, fixture);
  const root = panel(page);
  const modal = dialog(page);
  await button(root, '新建对话').click();
  await expect(modal).toContainText('Studio PC');
  await expect(send(page)).toBeDisabled();
  await expect(projectSelect(page)).toBeDisabled();
  await expect(modal.getByPlaceholder(/绝对路径/)).toHaveCount(0);
  await editor(page).fill(edited);
  await computerSelect(page).click();
  await expect(option(page, 'Studio PC')).toHaveAttribute('aria-disabled', 'true');
  await expect(option(page, '由调用方指定')).toHaveCount(0);
  await shot(page, mode + '-forward-offline');
  await option(page, 'Office PC').click();
  await expect(modal.locator('code')).toHaveCount(0);
  await projectSelect(page).press('Enter');
  await expect(option(page, '代码评审')).toBeVisible();
  await button(page, '加载更多').click();
  await option(page, '空项目').click();
  await expect(modal.locator('code')).toHaveText('D:\\Projects\\empty');
  await chooseProject(page, '不指定项目');
  await expect(modal.locator('code')).toHaveCount(0);
  await projectSelect(page).fill('评审');
  await expect(option(page, '代码评审')).toBeVisible();
  await expect(option(page, '空项目')).toHaveCount(0);
  await shot(page, mode + '-forward-search');
  await option(page, '代码评审').click();
  await expect(editor(page)).toHaveValue(edited);
  await expect(modal.locator('code')).toHaveText(reviews);
  await shot(page, mode + '-forward-create');
  await send(page).click();
  await expect(root.getByText('已发送到对话')).toBeVisible();
  expect(fixture.requests.filter(input => input.action.startsWith('forward'))).toEqual([{
    action: 'forwardTo', id: fixture.messages[0].id, deviceId: remote, cwd: reviews, message: edited,
  }]);
  await expect(root.getByRole('article')).toContainText('Office PC');
  await button(root, '查看对话').click();
  await expect(button(page, '切换主机：Office PC')).toBeVisible({ timeout: 20_000 });
}

export async function checkForwardLists(page: Page, mode: Mode, size: number, dark: boolean) {
  const fixture = new HookFixture();
  fixture.create(local, 'Dot', localProject);
  fixture.receive();
  fixture.projects[remote] = Array.from({ length: 24 }, (_, index) =>
    ({ name: '工作区 ' + (index + 1), cwd: 'D:\\Projects\\workspace-' + (index + 1) }));
  await open(page, mode, fixture, size, dark);
  await page.setViewportSize({ width: mode === 'web' ? 912 : 840, height: 750 });
  const variant = [mode, dark ? 'dark' : 'light', size, 'forward'].join('-');
  const root = panel(page);
  await root.locator('aside').getByRole('button', { name: /PR #42/ }).click();
  await button(root, '新建对话').click();
  const modal = dialog(page);
  await checkFormScrollbar(page);
  const fieldSize = await root.getByRole('article').evaluate(el => getComputedStyle(el).fontSize);
  await expect(modal.locator('strong').first()).toHaveCSS('font-size', fieldSize);
  await expect(modal.locator('strong').first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(editor(page)).toHaveCSS('font-size', fieldSize);
  await expect(editor(page)).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await projectSelect(page).press('Enter');
  await expect(option(page, '远程助手')).toBeVisible();
  await checkList(page, false);
  await shot(page, variant + '-fit');
  await page.keyboard.press('Escape');
  await chooseComputer(page, 'Office PC');
  await projectSelect(page).press('Enter');
  const last = option(page, '工作区 24');
  await expect(last).toBeAttached();
  const list = await checkList(page, true);
  await list.hover();
  await page.mouse.wheel(0, 7000);
  await expect(last).toBeInViewport();
  await shot(page, variant + '-overflow');
  await last.click();
  await expect(modal.locator('code')).toHaveText('D:\\Projects\\workspace-24');
  await editor(page).focus();
  await shot(page, variant + '-selected');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await button(root, '追加到对话').click();
  await checkFormScrollbar(page);
  await modal.getByText('更新使用指南').click();
  await expect(send(page)).toBeEnabled();
  await shot(page, variant + '-append');
}

async function checkList(page: Page, overflow: boolean) {
  const list = page.locator('.ant-select-dropdown:visible .rc-virtual-list-holder')
    .filter({ has: option(page, '不指定项目') });
  await expect.poll(() => list.evaluate(el => ({
    overflow: el.scrollHeight > el.clientHeight + 1,
    cropped: el.scrollWidth > el.clientWidth + 1,
    width: getComputedStyle(el, '::-webkit-scrollbar').width,
    aligned: Math.abs(el.getBoundingClientRect().right
      - el.closest('.ant-select-dropdown')!.getBoundingClientRect().right) < 2,
  }))).toEqual({ overflow, cropped: false, width: '8px', aligned: true });
  return list;
}
