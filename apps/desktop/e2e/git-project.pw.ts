import { expect, test } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { gitProjectJourney, openProjectMenu } from '../../../shared/testing/gitProjectJourney.mts';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });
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
