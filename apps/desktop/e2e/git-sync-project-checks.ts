import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { button, calls, dialog, open, setGitDocumentVisible, shot, type Mode, type Width } from './git-sync-controls';

type ProjectAction = { action: string; cwd: string; job?: string };
const actions = async (page: Page): Promise<ProjectAction[]> => JSON.parse(
  await page.locator('body').getAttribute('data-git-project-actions') ?? '[]');

async function verifyResume(page: Page, info: TestInfo, mode: Mode, width: Width) {
  await open(page, mode, width, '&syncNewFolder');
  await button(page, '创建或克隆仓库').click();
  const modal = dialog(page);
  const footer = modal.locator('.ant-modal-footer');
  await button(modal.locator('.git-sync-tabs'), '克隆仓库').click();
  await modal.locator('#git-project-url').fill('https://example.org/studio/legacy-slow.git');
  await button(modal, '测试连接').click();
  await expect(footer).toContainText('42%');
  const first = await actions(page);
  const cwd = 'C:/project';
  const job = first[1].job;
  expect(job).toBeTruthy();
  const read = { action: 'projectStatus', cwd, job };
  expect(first).toEqual([{ action: 'startProject', cwd }, read]);
  await setGitDocumentVisible(page, false);
  await expect(modal).toHaveCount(0);
  expect(await actions(page)).toEqual(first);
  await setGitDocumentVisible(page, true);
  await expect(footer).toContainText('84%');
  await expect(button(footer, '刷新状态')).toBeEnabled();
  await expect(button(footer, '取消')).toBeInViewport({ ratio: 1 });
  await shot(page, info, [mode, width, 'setup-test-resumed'].join('-'));
  await button(footer, '取消').click();
  await expect(modal.getByText('操作已取消。')).toBeInViewport();
  expect(await actions(page)).toEqual([...first, read, { action: 'cancelProject', cwd, job }]);
}

async function start(page: Page, clone: boolean) {
  const modal = dialog(page);
  if (clone) {
    await button(page, '创建或克隆仓库').click();
    await button(modal.locator('.git-sync-tabs'), '克隆仓库').click();
    await modal.locator('#git-project-url').fill('https://example.org/studio/legacy-slow.git');
    await button(modal, '登录').click();
  } else {
    await button(page, '推送 Push').click();
    await expect(button(modal, '推送 Push')).toBeEnabled();
    await button(modal, '远程仓库').click();
    await button(modal, '管理登录').click();
  }
  await modal.getByLabel('用户名', { exact: true }).fill('alex');
  await modal.getByLabel('访问令牌或密码', { exact: true }).fill('fixture');
  if (clone) await button(modal.locator('.ant-modal-footer'), '克隆仓库').click();
  else await button(modal, '测试连接').click();
}

async function verifyReconnect(page: Page, info: TestInfo, mode: Mode, width: Width) {
  const modal = dialog(page);
  const footer = modal.locator('.ant-modal-footer');
  const refresh = button(footer, '刷新状态');
  const cancel = button(footer, '取消');
  const connect = (detail: boolean) => page.evaluate(value =>
    window.dispatchEvent(new CustomEvent('fixture-git-connected', { detail: value })), detail);
  for (const action of ['checkout', 'login']) {
    const clone = action === 'checkout';
    const prefix = [mode, width, 'legacy', action].join('-');
    await open(page, mode, width, clone ? '&syncNewFolder' : '&legacyProject');
    if (width === 'phone-large') await page.evaluate(() => {
      document.documentElement.style.setProperty('--git-safe-top', '40px');
      document.documentElement.style.setProperty('--git-safe-bottom', '24px');
    });
    await start(page, clone);
    await expect(refresh).toBeEnabled();
    await expect(refresh).toBeInViewport({ ratio: 1 });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(modal.locator('.ant-modal-close')).toHaveCount(0);
    await expect(button(modal, '关闭')).toHaveCount(0);
    await refresh.focus();
    await page.keyboard.press('Escape');
    await expect(cancel).toBeEnabled();
    if (!clone) {
      await expect(footer.getByRole('alert')).toContainText('重新连接后查看结果');
      await expect(footer.getByRole('alert')).toBeInViewport({ ratio: 1 });
      await expect(modal).not.toContainText('检查项目目录');
      await expect(button(modal, '返回')).toBeDisabled();
      await expect(button(modal, '推送 Push')).toHaveCount(0);
      await shot(page, info, prefix + '-interrupted');
      await refresh.click();
    }
    await expect(footer).toContainText('42%');
    await expect(refresh).toBeEnabled();
    await connect(false);
    await expect(refresh).toBeDisabled();
    await expect(cancel).toBeDisabled();
    await connect(true);
    await expect(footer).toContainText('84%');
    await expect(footer.getByRole('status')).toBeInViewport({ ratio: 1 });
    await expect(refresh).toBeEnabled();
    if (width === 'phone-large') await expect.poll(() => modal.evaluate(element => {
      const { top, bottom } = element.getBoundingClientRect();
      return top >= 39 && bottom <= innerHeight - 23;
    })).toBe(true);
    await shot(page, info, prefix);
    if (clone) {
      await cancel.click();
      await expect(modal.getByText('操作已取消。')).toBeInViewport();
    } else {
      await refresh.click();
      await expect(modal.getByText(/连接成功/)).toBeInViewport();
    }
    await expect(refresh).toHaveCount(0);
    await expect(button(footer, '关闭')).toBeEnabled();
    await shot(page, info, prefix + '-finished');
  }
}

export function gitSyncProjectChecks() {
  test.describe('legacy project status in Git settings', () => {
    for (const mode of ['local', 'remote', 'web'] as const) {
      for (const width of mode === 'web' ? ['wide', 'phone'] as const : ['wide'] as const) {
        test(mode + '-' + width + ' resumes the same settings URL test after backgrounding', async ({ page }, info) => {
          await verifyResume(page, info, mode, width);
        });
      }
      for (const width of ['wide', 'narrow', 'phone', 'phone-large'] as const) {
        if (width.startsWith('phone') && mode !== 'web') continue;
        test(mode + '-' + width + ' retains checkout and login on reconnect', async ({ page }, info) => {
          await verifyReconnect(page, info, mode, width);
        });
      }
    }
  });

  test('a clone survives a workspace tab switch and releases its ID when the Git tab closes', async ({ page }) => {
    await open(page, 'local', 'wide', '&syncNewFolder');
    await start(page, true);
    const modal = dialog(page);
    await expect(modal).toContainText('42%');
    const first = await actions(page);
    // A workspace launcher can run outside the modal's pointer event path.
    await button(page, '打开任务验收').dispatchEvent('click');
    await expect(modal).toHaveCount(0);
    await expect(page.getByLabel('验收草稿')).toBeVisible();
    expect(await actions(page)).toEqual(first);
    await page.getByRole('tab', { name: 'Git', exact: true }).click();
    await expect(modal).toContainText('84%');
    await button(page, '打开任务验收').dispatchEvent('click');
    await expect(modal).toHaveCount(0);
    await button(page, '关闭Git').click();
    await expect.poll(() => actions(page)).toEqual([...first, first[1], { ...first[1], action: 'cancelProject' }]);
    await button(page, '打开 Git').click();
    await expect(button(page, '创建或克隆仓库')).toBeVisible();
    await expect(modal).toHaveCount(0);
  });

  test('nested repository login resumes on its host and cannot follow a background project switch',
    async ({ page }, info) => {
      await open(page, 'remote', 'narrow', '&legacyProject');
      await start(page, false);
      const modal = dialog(page);
      const footer = modal.locator('.ant-modal-footer');
      await expect(footer.getByRole('alert')).toContainText('重新连接后查看结果');
      const first = await actions(page);
      expect(first).toEqual([{ cwd: 'C:/project', action: 'startProject' },
        { cwd: 'C:/project', action: 'projectStatus', job: expect.any(String) }]);
      await setGitDocumentVisible(page, false);
      await expect(modal).toHaveCount(0);
      await setGitDocumentVisible(page, true);
      await expect(footer).toContainText('42%');
      await button(footer, '刷新状态').click();
      await expect(footer).toContainText('84%');
      await shot(page, info, 'remote-narrow-login-resumed');
      await setGitDocumentVisible(page, false);
      await expect(modal).toHaveCount(0);
      await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption({ label: 'Project B' });
      const expected = [...first, first[1], first[1], { ...first[1], action: 'cancelProject' }];
      await expect.poll(() => actions(page)).toEqual(expected);
      await setGitDocumentVisible(page, true);
      await button(page, '打开 Git').click();
      await expect(button(page, '切换分支')).toBeEnabled();
      await expect(modal).toHaveCount(0);
      expect(await actions(page)).toEqual(expected);
    });

  test('existing folder clone supports signing in before checkout', async ({ page }, info) => {
    await open(page, 'local', 'wide', '&syncNewFolder');
    await button(page, '创建或克隆仓库').click();
    const modal = dialog(page);
    await button(modal.locator('.git-sync-tabs'), '克隆仓库').click();
    await modal.getByRole('textbox', { name: '仓库地址' }).fill('https://github.com/team/private.git');
    await button(modal, '登录').click();
    await modal.getByLabel('访问令牌或密码', { exact: true }).fill('fixture');
    await button(modal, '测试连接').click();
    await expect(modal).toContainText('连接成功');
    await shot(page, info, 'local-wide-clone-login');
    await button(modal.locator('.ant-modal-footer'), '克隆仓库').click();
    await expect(modal).toHaveCount(0);
    await expect(button(page, '切换分支')).toBeEnabled();
    expect(await calls(page)).toEqual([]);
  });
}
