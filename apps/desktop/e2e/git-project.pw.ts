import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { gitProjectJourney, openProjectMenu } from '../../../shared/testing/gitProjectJourney.mts';
import { setGitDocumentVisible } from './git-sync-controls';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function startLegacyClone(page: Page, mode: string) {
  await page.goto('/e2e/project-picker-harness.html?mode=' + mode);
  await openProjectMenu(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('新建 Git 项目').click();
  await page.locator('#git-project-url').fill('https://example.org/studio/legacy-slow.git');
  await button('克隆仓库').last().click();
  await expect(page.getByText(/42%/)).toBeVisible();
  return button;
}

const projectActions = (page: Page) => page.evaluate(() =>
  (window as unknown as { projectActions: { action: string; job?: string }[] }).projectActions);

async function verifyPickerResume(page: Page, info: TestInfo, mode: string, reconnect: boolean) {
  const button = await startLegacyClone(page, mode);
  const connect = (ready: boolean) => page.evaluate(value => {
    (window as unknown as { setProjectConnected: (ready: boolean) => void }).setProjectConnected(value);
  }, ready);
  if (reconnect) {
    await connect(false);
    await expect(button('取消')).toBeDisabled();
    await expect(button('刷新状态')).toBeDisabled();
    await expect(page.getByRole('alert')).toContainText('重新连接后查看结果');
    await page.screenshot({ path: info.outputPath('remote-light-14-legacy-offline.png'), caret: 'initial' });
    await connect(true);
  } else {
    await setGitDocumentVisible(page, false);
    await expect(button('取消')).toBeHidden();
    await setGitDocumentVisible(page, true);
  }
  await expect(page.getByText(/84%/)).toBeVisible();
  await expect(button('刷新状态')).toBeEnabled();
  const name = reconnect ? 'remote-light-14-legacy-reconnected' : mode + '-light-14-picker-resumed';
  await page.screenshot({ path: info.outputPath(name + '.png'), caret: 'initial' });
  await button('取消').click();
  await expect(page.getByText('操作已取消。')).toBeVisible();
  const calls = await projectActions(page);
  expect(calls.map(call => call.action)).toEqual(['startProject', 'projectStatus', 'projectStatus', 'cancelProject']);
  expect(new Set(calls.slice(1).map(call => call.job)).size).toBe(1);
  expect(calls[1].job).toBeTruthy();
}

test('remote keeps the active legacy job across loss of the chat connection', async ({ page }, info) => {
  await verifyPickerResume(page, info, 'remote', true);
});

for (const mode of ['local', 'remote', 'web']) {
  test(mode + ' keeps the active legacy job across backgrounding', async ({ page }, info) => {
    await verifyPickerResume(page, info, mode, false);
  });
  test(mode + ' isolates a background clone when the selected project changes', async ({ page }) => {
    const button = await startLegacyClone(page, mode);
    await setGitDocumentVisible(page, false);
    await expect(button('取消')).toBeHidden();
    const first = await projectActions(page);
    await page.evaluate(() => window.dispatchEvent(new Event('fixture-switch-project')));
    const expected = [...first, { ...first[1], action: 'cancelProject' }];
    await expect.poll(() => projectActions(page)).toEqual(expected);
    await setGitDocumentVisible(page, true);
    await expect(page.getByTestId('selected-project')).toContainText('/docs');
    await expect(button('刷新状态')).toHaveCount(0);
    expect(await projectActions(page)).toEqual(expected);
  });
}

for (const mode of ['local', 'remote']) {
  test(mode + ' selects a private key file, keeps the form when browsing and switches language offline',
    async ({ page }, info) => {
      await page.goto('/e2e/project-picker-harness.html?mode=' + mode + '&keys');
      await openProjectMenu(page);
      await page.getByRole('button', { name: '新建 Git 项目', exact: true }).click();
      const url = page.locator('#git-project-url');
      const login = page.getByRole('button', { name: '登录', exact: true });
      await expect(login).toBeDisabled();
      await url.fill('git@code.example:studio/team.git');
      await login.click();
      await page.getByRole('button', { name: 'SSH 私钥', exact: true }).click();
      const chooser = page.locator('.project-explorer-modal');
      const confirm = chooser.getByRole('button', { name: '确定', exact: true });
      await chooser.getByRole('button', { name: 'Home', exact: true }).click();
      await expect(confirm).toBeDisabled();
      await chooser.getByRole('option', { name: /id_ed25519\.pub/ }).click();
      await expect(confirm).toBeDisabled();
      await chooser.locator('[role=option][data-path$="/id_ed25519"]').click();
      await expect(confirm).toBeEnabled();
      await page.screenshot({ path: info.outputPath(mode + '-light-14-key-picker.png'), caret: 'initial' });
      await confirm.click();
      const key = page.getByLabel('私钥文件路径', { exact: true });
      await expect(key).toHaveValue('C:/Users/RemoteUser/id_ed25519');
      await page.getByRole('button', { name: '选择目录', exact: true }).click();
      await chooser.getByRole('option', { name: /zczd-wms-b/ }).click();
      await chooser.getByRole('button', { name: '选择文件夹', exact: true }).click();
      await expect(page.locator('#git-project-directory')).toHaveValue(/backend\/zczd-wms-b$/);
      await expect(key).toHaveValue('C:/Users/RemoteUser/id_ed25519');
      await page.context().setOffline(true);
      for (const locale of ['en', 'ja', 'ru', 'zh']) {
        await page.evaluate(language => (window as unknown as { setExplorerLanguage: (locale: string) => void })
          .setExplorerLanguage(language), locale);
        await expect(page.getByRole('dialog')).toContainText(testText('client.gitProject.new', {}, locale));
        await expect(page.getByLabel(testText('client.gitProject.keyPath', {}, locale), { exact: true }))
          .toHaveValue('C:/Users/RemoteUser/id_ed25519');
        await page.screenshot({ path: info.outputPath(mode + '-light-14-key-' + locale + '.png'), caret: 'initial' });
      }
    });

  for (const dark of [false, true]) {
    for (const font of [14, 20]) {
      const prefix = [mode, dark ? 'dark' : 'light', font].join('-');
      test('create or clone a Git project ' + prefix, async ({ page }, info) => {
        await page.setViewportSize(font === 14 ? { width: 1150, height: 780 } : { width: 720, height: 690 });
        await page.goto('/e2e/project-picker-harness.html?mode=' + mode + '&font=' + font + (dark ? '&dark' : ''));
        await gitProjectJourney({ page, info, prefix });
        await page.goto('/e2e/project-picker-harness.html?many&mode=' + mode + '&font=' + font + (dark ? '&dark' : ''));
        await openProjectMenu(page);
        const list = page.locator('.ant-popover [role=menu]');
        await list.hover();
        await page.mouse.wheel(0, 3000);
        await expect(list.getByRole('menuitemradio').last()).toBeInViewport();
        await page.screenshot({ path: info.outputPath(prefix + '-scroll.png'), caret: 'initial' });
      });
    }
  }
}
