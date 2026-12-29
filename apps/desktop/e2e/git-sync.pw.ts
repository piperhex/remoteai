import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { FETCHED_TIP } from './git-sync-fixture';

type Mode = 'local' | 'remote' | 'web';
type Width = 'wide' | 'narrow' | 'phone';
const dialog = (page: Page) => page.locator('.git-sync-dialog:visible');
const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true });
const check = (page: Page | Locator, name: string) => page.getByRole('checkbox', { name, exact: true });
const calls = async (page: Page) => JSON.parse(await page.locator('body').getAttribute('data-git-sync-calls') ?? '[]');
const child = 'C:/project/packages/shared';
const fetched = (cwd = 'C:/project', remote = 'origin') =>
  ({ cwd, request: expect.objectContaining({ action: 'fetch', remote }) });

test.use({ actionTimeout: 12_000 });
test.setTimeout(75_000);

async function open(page: Page, mode: Mode, width: Width, flags = '') {
  await page.setViewportSize({ width: width === 'wide' ? 1440 : width === 'narrow' ? 940 : 390,
    height: width === 'wide' ? 960 : 880 });
  await page.goto('/e2e/workspace-drawer-harness.html?mode=' + mode + '&workflows'
    + (width === 'narrow' ? '&dark&font=20' : '&font=14') + flags);
  await expect(button(page, mode === 'web' ? '打开工具' : '打开 Git')).toBeVisible({ timeout: 60_000 });
  if (mode === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  if (!flags.includes('syncNewFolder')) await expect(button(page, '切换分支')).toBeEnabled();
}

async function shot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect.poll(() => dialog(page).evaluate(el => getComputedStyle(el).opacity === '1'
    && !el.getAnimations().some(animation => animation.playState === 'running'))).toBe(true);
  await expect.poll(() => dialog(page).locator('.ant-modal-body')
    .evaluate(body => body.scrollWidth <= body.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
}

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const width of ['wide', 'narrow', 'phone'] as const) {
    if (width === 'phone' && mode !== 'web') continue;
    const prefix = mode + '-' + width;
    for (const [action, label] of [['update', '更新项目'], ['pull', '拉取 Pull'], ['push', '推送 Push']]) {
      test(prefix + ' fetches before ' + action + ' preview and waits for confirmation', async ({ page }, info) => {
        await open(page, mode, width, '&syncLatest' + (width === 'narrow' ? '&syncUnpublished' : ''));
        await button(page, label).click();
        const modal = dialog(page);
        await expect(modal).toContainText(action === 'push' ? '待推送的提交 · 2' : '待拉取的提交 · 1');
        await expect(modal).not.toContainText('上次获取的记录');
        await expect(button(modal, label)).toBeEnabled();
        expect(await calls(page)).toEqual([fetched()]);
        await shot(page, info, prefix + '-' + action + '-fresh');
        await button(modal, label).click();
        await expect(modal).toContainText('已完成');
        expect(await calls(page)).toMatchObject([fetched(), { request: {
          action: action === 'push' ? 'push' : 'pull', destination: { expected: FETCHED_TIP },
        } }]);
      });
    }

    test(prefix + ' previews and publishes only checked repository destinations', async ({ page }, info) => {
      await open(page, mode, width, '&submodules');
      await page.getByRole('tab', { name: '日志', exact: true }).click();
      await page.getByRole('combobox', { name: 'Git 仓库', exact: true }).selectOption(child);
      await button(page, '推送 Push').click();
      const modal = dialog(page);
      await expect(check(modal, '包含 packages/shared')).toBeChecked();
      await expect(check(modal, '包含 project')).not.toBeChecked();
      await expect(check(modal, '包含 apps/native')).toBeDisabled();
      await expect(modal.getByText('待推送的提交 · 2')).toBeVisible();
      await shot(page, info, prefix + '-scoped-push');
      await modal.getByRole('button', { name: /合并工具面板/ }).click();
      await modal.getByRole('button', { name: /src\/app.ts/ }).click();
      await expect(modal).toContainText('committed change');
      await shot(page, info, prefix + '-commit-detail');
      await button(modal, '推送 Push').click();
      await expect(modal).toContainText('已完成');
      expect(await calls(page)).toEqual([fetched(child), {
        cwd: child,
        request: expect.objectContaining({ action: 'push', destination: expect.objectContaining({
          remote: 'origin', target: 'feature/shared',
        }) }),
      }]);
    });

    test(prefix + ' compares revisions and manages branch/tag/remote mappings', async ({ page }, info) => {
      await open(page, mode, width);
      await button(page, '切换分支').click();
      await button(page, '管理分支').click();
      const modal = dialog(page);
      await modal.locator('.git-sync-row').filter({ hasText: 'feature/git' }).click();
      await shot(page, info, prefix + '-branches');
      await button(modal, '比较').click();
      await modal.getByRole('button', { name: /src\/app.ts/ }).click();
      await expect(modal).toContainText('new code');
      await shot(page, info, prefix + '-comparison');
      await button(modal, '返回').click();
      await button(modal, '合并或变基').click();
      await modal.getByRole('combobox', { name: '整合方式' }).selectOption('rebase');
      await expect(modal).toContainText('将 main 的提交重放到 feature/git');
      await button(modal, '返回').click();
      await button(modal, '标签').click();
      await button(modal, '新建标签').click();
      await modal.getByRole('textbox', { name: '标签名称' }).fill('v2.1');
      await modal.getByRole('textbox', { name: /标签说明/ }).fill('Release');
      await shot(page, info, prefix + '-tag');
      await button(modal, '新建标签').click();
      await expect(modal.locator('.git-sync-row').filter({ hasText: 'v2.1' })).toBeVisible();
      await button(modal, '远程仓库').click();
      await button(modal, '编辑远程仓库').click();
      await modal.getByRole('textbox', { name: '仓库地址' }).fill('https://example.invalid/chosen.git');
      await shot(page, info, prefix + '-remote');
      await button(modal, '保存').click();
      await expect(modal).toContainText('https://example.invalid/chosen.git');
      await button(modal, '目录映射').click();
      await button(modal, '查找仓库').click();
      await button(modal, 'components/editor').click();
      await button(modal, '加入项目').click();
      await expect(button(modal, '移除映射')).toBeVisible();
      await shot(page, info, prefix + '-mapping');
      expect(await calls(page)).toMatchObject([
        { request: { action: 'createTag', tag: 'v2.1', message: 'Release' } },
        { request: { action: 'editRemote', remote: 'origin', url: 'https://example.invalid/chosen.git' } },
        { request: { action: 'mapRepository', path: 'components/editor', include: true } },
      ]);
    });
  }
}

for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' publishes a new branch from Commit and Push without an existing upstream', async ({ page }, info) => {
    await open(page, mode, 'wide', '&syncUnpublished');
    await check(page, '选择 src/app.ts').check();
    await page.getByRole('textbox', { name: '提交说明', exact: true }).fill('Only the selected file');
    await button(page, '提交并推送').click();
    const modal = dialog(page);
    await expect(check(modal, '将目标设为上游分支')).toBeChecked();
    await modal.getByRole('combobox', { name: '远程分支' }).fill('feature/new');
    await expect(button(modal, '提交并推送')).toBeEnabled();
    await shot(page, info, mode + '-first-publish');
    expect(await calls(page)).toHaveLength(0);
    await button(modal, '提交并推送').click();
    await expect(modal).toHaveCount(0);
    const recorded = await calls(page);
    expect(recorded).toMatchObject([
      { request: { action: 'checkPush', destination: { target: 'feature/new' } } },
      { request: { action: 'push', destination: { target: 'feature/new' }, setUpstream: true } },
    ]);
    expect(recorded[0].request.snapshot.head).not.toEqual(recorded[1].request.snapshot.head);
  });

  test(mode + ' reviews incoming changes for a rejected push and offers a safe retry', async ({ page }, info) => {
    await open(page, mode, 'narrow', '&syncRejected');
    await button(page, '推送 Push').click();
    const modal = dialog(page);
    await button(modal, '推送 Push').click();
    await expect(modal).toContainText('请先拉取并整合更改');
    await shot(page, info, mode + '-push-recovery');
    await button(modal, '检查并拉取').click();
    await modal.getByRole('combobox', { name: '整合方式' }).selectOption('ffOnly');
    await expect(modal).toContainText('待拉取的提交 · 1');
    await shot(page, info, mode + '-pull');
    await button(modal, '拉取 Pull').click();
    await expect(button(modal, '重新检查推送')).toBeVisible();
    expect(await calls(page)).toMatchObject([fetched(), { request: { action: 'push' } },
      fetched(), { request: { action: 'pull', method: 'ffOnly' } }]);
  });
}

test('new project setup validates clone options and initializes the selected folder', async ({ page }, info) => {
  await open(page, 'local', 'wide', '&syncNewFolder');
  await expect(button(page, '刷新 Git')).toBeEnabled();
  await expect(button(page, '切换分支')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '提交说明' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('local-wide-new-folder.png'), animations: 'disabled', caret: 'initial' });
  await button(page, '创建或克隆仓库').click();
  const modal = dialog(page);
  await modal.locator('.git-sync-tabs').getByRole('button', { name: '克隆仓库' }).click();
  await expect(button(modal.locator('.ant-modal-footer'), '克隆仓库')).toBeDisabled();
  await modal.getByRole('textbox', { name: '仓库地址' }).fill('https://user:private@example.invalid/new.git');
  await expect(button(modal.locator('.ant-modal-footer'), '克隆仓库')).toBeDisabled();
  await expect(modal).toContainText('不要在地址中包含密码或令牌');
  expect(await calls(page)).toHaveLength(0);
  await modal.getByRole('textbox', { name: '仓库地址' }).fill('https://example.invalid/new.git');
  await check(modal, '浅克隆').check();
  await check(modal, '同时克隆子模块').check();
  await shot(page, info, 'local-clone');
  await modal.locator('.git-sync-tabs').getByRole('button', { name: '创建仓库' }).click();
  await modal.getByRole('textbox', { name: '初始分支名' }).fill('trunk');
  await shot(page, info, 'local-init');
  await button(modal.locator('.ant-modal-footer'), '创建仓库').click();
  await expect(modal).toHaveCount(0);
  await expect(button(page, '切换分支')).toBeEnabled();
  expect(await calls(page)).toEqual([{ cwd: 'C:/project', request: { action: 'init', branch: 'trunk' } }]);
});

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const width of ['wide', 'narrow'] as const) {
    test(mode + '-' + width + ' manages Git login for the selected repository', async ({ page }, info) => {
      await open(page, mode, width);
      await button(page, '推送 Push').click();
      const modal = dialog(page);
      await expect(button(modal, '推送 Push')).toBeEnabled();
      await button(modal, '远程仓库').click();
      await button(modal, '管理登录').click();
      const secret = modal.getByLabel('访问令牌或密码', { exact: true });
      await expect(button(modal, '登录并保存')).toBeDisabled();
      await modal.getByLabel('用户名', { exact: true }).fill('alex');
      await secret.fill('fixture');
      await button(modal, '测试连接').click();
      await expect(modal).toContainText('连接成功');
      await secret.focus();
      await shot(page, info, mode + '-' + width + '-manage-login');
      await button(modal, '登录并保存').click();
      await expect(modal).toContainText('登录信息已保存');
      await expect(secret).toHaveValue('');
      await button(modal, '忘记登录信息').click();
      await button(page.locator('.ant-popconfirm:visible'), '忘记登录信息').click();
      await expect(modal).toContainText('已移除为此仓库保存的登录信息');
      expect(await calls(page)).toEqual([fetched()]);
    });
  }
}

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

test('publishes with an added remote, preserves the selected branch and does not republish', async ({ page }, info) => {
  await open(page, 'remote', 'narrow', '&syncUnpublished&syncNoRemote');
  await button(page, '推送 Push').click();
  const modal = dialog(page);
  await expect(button(modal, '推送 Push')).toBeDisabled();
  await modal.getByRole('textbox', { name: '仓库地址' }).fill('git@example.invalid:team/fork');
  await button(modal, '保存').click();
  await expect(button(modal, '发布分支')).toBeEnabled();
  await modal.getByRole('combobox', { name: '本地分支' }).selectOption('review');
  await modal.getByRole('combobox', { name: '远程分支' }).fill('from-review');
  await expect(button(modal, '发布分支')).toBeEnabled();
  await shot(page, info, 'remote-narrow-alternate-publish');
  await button(modal, '发布分支').click();
  await expect(modal).toContainText('已完成');
  await expect(button(modal, '发布分支')).toHaveCount(0);
  expect(await calls(page)).toMatchObject([
    { request: { action: 'addRemote', name: 'origin', url: 'git@example.invalid:team/fork' } },
    fetched(),
    { request: { action: 'push', setUpstream: true, destination: {
      source: { branch: 'review' }, remote: 'origin', target: 'from-review', expected: null,
    } } },
  ]);
});

test('combined submission preflights and publishes the selected child before the required parent reference',
  async ({ page }, info) => {
    await open(page, 'remote', 'wide', '&submodules');
    await check(page, '选择 packages/shared/src/app.ts').check();
    await page.getByRole('textbox', { name: '提交说明', exact: true }).fill('Selected nested edit');
    await button(page, '提交并推送').click();
    const modal = dialog(page);
    await expect(check(modal, '包含 packages/shared')).toBeChecked();
    await expect(check(modal, '包含 project')).toBeChecked();
    await expect(check(modal, '包含 project')).toBeDisabled();
    await expect(modal.getByText('待推送的提交 · 2')).toHaveCount(2);
    await shot(page, info, 'remote-wide-commit-push-dependencies');
    await button(modal, '提交并推送').click();
    await expect(modal).toHaveCount(0);
    expect(await calls(page)).toMatchObject([
      { cwd: child, request: { action: 'checkPush' } },
      { cwd: 'C:/project', request: { action: 'checkPush' } },
      { cwd: child, request: { action: 'push' } },
      { cwd: 'C:/project', request: { action: 'push' } },
    ]);
    await expect(page.locator('body')).toHaveAttribute('data-git-submissions', JSON.stringify([
      { operation: 'commit', cwd: child }, { operation: 'commit', cwd: 'C:/project' },
    ]));
  });

test('choosing complete history targets a single remote', async ({ page }, info) => {
  await open(page, 'web', 'wide', '&syncMany&syncShallow');
  await button(page, '获取 Fetch').click();
  const modal = dialog(page);
  await expect(check(modal, '获取此仓库的所有远程记录')).toBeChecked();
  await check(modal, '获取完整历史').check();
  await modal.getByRole('combobox', { name: '远程仓库' }).selectOption('backup');
  await expect(check(modal, '获取此仓库的所有远程记录')).not.toBeChecked();
  await shot(page, info, 'web-wide-fetch-all-history');
  await button(modal, '获取 Fetch').click();
  await expect(modal).toContainText('已完成');
  expect(await calls(page)).toMatchObject([{ request: { action: 'fetch', remote: 'backup', full: true } }]);
});

test('a rejected combined child push reopens exactly the rejected child with its chosen destination',
  async ({ page }, info) => {
    await open(page, 'web', 'wide', '&submodules&syncRejected');
    await check(page, '选择 packages/shared/src/app.ts').check();
    await page.getByRole('textbox', { name: '提交说明', exact: true }).fill('Publish nested edit');
    await button(page, '提交并推送').click();
    const modal = dialog(page);
    await expect(check(modal, '包含 packages/shared')).toBeChecked();
    await modal.getByRole('region', { name: 'packages/shared' })
      .getByRole('combobox', { name: '远程分支' }).fill('chosen/nested');
    await button(modal, '提交并推送').click();
    await expect(button(modal, '重新检查推送')).toBeVisible();
    await button(modal, '重新检查推送').click();
    await expect(check(modal, '包含 packages/shared')).toBeChecked();
    await expect(check(modal, '包含 project')).not.toBeChecked();
    await expect(modal.getByRole('combobox', { name: '远程分支' })).toHaveValue('chosen/nested');
    await expect(button(modal, '发布分支')).toBeEnabled();
    await shot(page, info, 'web-wide-child-retry');
    expect(await calls(page)).toMatchObject([
      { cwd: child, request: { action: 'checkPush' } },
      { cwd: 'C:/project', request: { action: 'checkPush' } },
      { cwd: child, request: { action: 'push' } },
      fetched(child),
    ]);
    await expect(page.locator('body')).toHaveAttribute('data-git-submissions', JSON.stringify([
      { operation: 'commit', cwd: child },
    ]));
  });

test('editing or replacing a push destination invalidates an earlier confirmation', async ({ page }) => {
  await open(page, 'local', 'wide');
  await button(page, '推送 Push').click();
  const modal = dialog(page);
  await expect(button(modal, '推送 Push')).toBeEnabled();
  await button(modal, '远程仓库').click();
  await expect(button(modal, '推送 Push')).toBeDisabled();
  await button(modal, '返回').click();
  await expect(button(modal, '推送 Push')).toBeEnabled();
  await modal.getByRole('combobox', { name: '远程分支' }).fill('');
  await expect(button(modal, '推送 Push')).toBeDisabled();
  await button(modal.locator('.ant-modal-footer'), '关闭').click();
  expect(await calls(page)).toEqual([fetched()]);
});

test('an offline language switch preserves the reviewed target', async ({ page, context }, info) => {
  await open(page, 'web', 'phone');
  await button(page, '推送 Push').click();
  const modal = dialog(page);
  await modal.getByRole('combobox', { name: '远程分支' }).fill('feature/locales');
  await expect(button(modal, '发布分支')).toBeEnabled();
  await context.setOffline(true);
  for (const [lang, title, field] of [
    ['en', 'Review push', 'Remote branch'],
    ['ja', 'プッシュを確認', 'リモートブランチ'],
    ['ru', 'Проверка отправки', 'Удалённая ветка'],
    ['zh', '预览推送', '远程分支'],
  ]) {
    await page.evaluate(language => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, language);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: language }));
    }, lang);
    await expect(modal).toContainText(title);
    await expect(modal.getByRole('combobox', { name: field, exact: true })).toHaveValue('feature/locales');
    await expect(modal).not.toContainText('client.gitSync.');
    await shot(page, info, 'web-phone-publish-' + lang);
  }
  expect(await calls(page)).toEqual([fetched()]);
});

for (const width of ['wide', 'narrow', 'phone'] as const) {
  test('web-' + width + ' empty folder keeps refresh available and cancel performs no write', async ({ page }, info) => {
    await open(page, 'web', width, '&syncNewFolder');
    await expect(button(page, '刷新 Git')).toBeEnabled();
    await expect(button(page, '切换分支')).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: '提交说明' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('web-' + width + '-new-folder.png'), animations: 'disabled',
      caret: 'initial' });
    await button(page, '创建或克隆仓库').click();
    await button(dialog(page).locator('.git-sync-tabs'), '克隆仓库').click();
    await shot(page, info, 'web-' + width + '-clone');
    await button(dialog(page).locator('.ant-modal-footer'), '关闭').click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(button(page, '刷新 Git')).toBeEnabled();
    expect(await calls(page)).toHaveLength(0);
  });
}

test('an empty folder can request a shallow recursive clone without touching the real filesystem',
  async ({ page }, info) => {
    await open(page, 'remote', 'narrow', '&syncNewFolder');
    await expect(button(page, '刷新 Git')).toBeEnabled();
    await button(page, '刷新 Git').click();
    await expect(button(page, '创建或克隆仓库')).toBeEnabled();
    await page.screenshot({ path: info.outputPath('remote-narrow-new-folder.png'), animations: 'disabled',
      caret: 'initial' });
    await button(page, '创建或克隆仓库').click();
    const modal = dialog(page);
    await button(modal.locator('.git-sync-tabs'), '克隆仓库').click();
    await modal.getByRole('textbox', { name: '仓库地址' }).fill('ssh://git@example.invalid/team/repo.git');
    await check(modal, '浅克隆').check();
    await check(modal, '同时克隆子模块').check();
    await shot(page, info, 'remote-narrow-clone');
    await button(modal.locator('.ant-modal-footer'), '克隆仓库').click();
    await expect(modal).toHaveCount(0);
    await expect(button(page, '切换分支')).toBeEnabled();
    expect(await calls(page)).toEqual([{ cwd: 'C:/project', request: {
      action: 'clone', url: 'ssh://git@example.invalid/team/repo.git', recursive: true, depth: 50,
    } }]);
  });

test('update can target only one repository and uses the reviewed integration strategy', async ({ page }, info) => {
  await open(page, 'local', 'wide', '&submodules');
  await button(page, '更新项目').click();
  const modal = dialog(page);
  await expect(check(modal, '包含 project')).toBeChecked();
  await expect(check(modal, '包含 packages/shared')).toBeChecked();
  await expect(modal.getByText('待拉取的提交 · 1')).toHaveCount(2);
  expect(await calls(page)).toEqual([fetched(), fetched(child)]);
  await check(modal, '包含 project').uncheck();
  await modal.getByRole('combobox', { name: '整合方式' }).selectOption('rebase');
  await expect(button(modal, '更新项目')).toBeEnabled();
  await shot(page, info, 'local-wide-update');
  await button(modal, '更新项目').click();
  await expect(modal).toContainText('已完成');
  expect(await calls(page)).toMatchObject([fetched(), fetched(child), { cwd: child, request: { action: 'pull',
    method: 'rebase', update: true, destination: { target: 'feature/shared' },
  } }]);
});

test('failed auto-fetch hides stale counts and can be retried without closing', async ({ page }, info) => {
  await open(page, 'remote', 'wide', '&syncLatest&syncFetchError');
  await button(page, '更新项目').click();
  const modal = dialog(page);
  await expect(modal.getByRole('alert')).toContainText('检查电脑的网络');
  await expect(modal).not.toContainText('待拉取的提交');
  await expect(button(modal, '更新项目')).toBeDisabled();
  await shot(page, info, 'remote-wide-fetch-error');
  await button(modal, '获取最新记录').click();
  await expect(modal).toContainText('待拉取的提交 · 1');
  await expect(modal.getByRole('alert')).toHaveCount(0);
  await expect(button(modal, '更新项目')).toBeEnabled();
  expect(await calls(page)).toEqual([fetched(), fetched()]);
});

test('switching remotes during a fetch reviews only the new destination', async ({ page }, info) => {
  await open(page, 'web', 'wide', '&syncLatest&syncWait&syncMany');
  await button(page, '拉取 Pull').click();
  const modal = dialog(page);
  await expect.poll(() => calls(page)).toEqual([fetched()]);
  await expect(button(modal, '拉取 Pull')).toBeDisabled();
  await expect(button(modal, '获取最新记录')).toBeDisabled();
  await expect(modal).not.toContainText('待拉取的提交');
  await shot(page, info, 'web-wide-fetching');
  const picker = modal.getByRole('combobox', { name: '远程仓库' });
  await picker.selectOption('backup');
  await expect(modal).toContainText('待拉取的提交 · 1');
  await page.evaluate(() => window.dispatchEvent(new Event('release-fetch')));
  await expect(picker).toHaveValue('backup');
  await button(modal, '获取最新记录').click();
  await expect(button(modal, '拉取 Pull')).toBeEnabled();
  await button(modal.locator('.ant-modal-footer'), '关闭').click();
  expect(await calls(page)).toEqual([fetched(), fetched('C:/project', 'backup'), fetched('C:/project', 'backup')]);
});

test('branch creation, rename, deletion and restore use their original object', async ({ page }, info) => {
  await open(page, 'web', 'phone');
  await button(page, '切换分支').click();
  await button(page, '管理分支').click();
  const modal = dialog(page);
  await button(modal, '新建分支').click();
  await modal.getByRole('textbox', { name: '分支名称' }).fill('task/beta');
  await check(modal, '创建后切换到新分支').uncheck();
  await shot(page, info, 'web-phone-new-branch');
  await button(modal, '新建分支').click();
  await modal.locator('.git-sync-row').filter({ hasText: 'task/beta' }).click();
  await button(modal, '重命名').click();
  await modal.getByRole('textbox', { name: '新名称' }).fill('task/final');
  await button(modal, '重命名').click();
  await modal.locator('.git-sync-row').filter({ hasText: 'task/final' }).click();
  await button(modal, '删除').click();
  await expect(modal).toContainText('仅删除已合并');
  await button(modal, '删除').click();
  await expect(modal).toContainText('已删除 task/final');
  await shot(page, info, 'web-phone-undo-removal');
  await button(modal, '恢复').click();
  await button(page.locator('.ant-popconfirm:visible'), '恢复').click();
  await expect(modal.locator('.git-sync-row').filter({ hasText: 'task/final' })).toBeVisible();
  const events = await calls(page);
  expect(events).toMatchObject([
    { request: { action: 'createBranch', branch: 'task/beta', checkout: false } },
    { request: { action: 'renameBranch', name: 'task/final' } },
    { request: { action: 'deleteBranch', branch: 'task/final' } },
    { request: { action: 'restore', reference: 'refs/heads/task/final', id: events[2].request.id } },
  ]);
});

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const width of ['wide', 'narrow'] as const) {
    test(mode + '-' + width + ' scrolls to the final branch, filters back to one and avoids scrollbars when it fits',
      async ({ page }, info) => {
        await open(page, mode, width, '&syncMany');
        await button(page, '切换分支').click();
        const popup = page.locator('.git-branch-list:visible');
        await popup.hover();
        await page.mouse.wheel(0, 6000);
        await expect.poll(() => popup.evaluate(el => el.scrollTop > 0
          && el.scrollHeight <= el.clientHeight + el.scrollTop + 2)).toBe(true);
        await expect(popup.getByText('feature/review-47', { exact: true })).toBeVisible();
        await page.screenshot({ path: info.outputPath(mode + '-' + width + '-branch-menu.png'),
          animations: 'disabled', caret: 'initial' });
        await button(page, '管理分支').click();
        const list = dialog(page).locator('.git-sync-list');
        await list.hover();
        await page.mouse.wheel(0, 6000);
        await expect.poll(() => list.evaluate(el => el.scrollTop > 0
          && el.scrollHeight <= el.clientHeight + el.scrollTop + 2)).toBe(true);
        await shot(page, info, mode + '-' + width + '-branches-end');
        await dialog(page).getByRole('textbox', { name: '搜索分支或标签' }).fill('review-47');
        await expect(list.locator('.git-sync-row')).toHaveCount(1);
        expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
        await shot(page, info, mode + '-' + width + '-branches-filtered');
      });
  }
}
