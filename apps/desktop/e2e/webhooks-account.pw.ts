import { expect, test, type Page } from '@playwright/test';
import { demoKey, HookFixture, local, remote, reviews, start, type Mode } from './webhooks-fixture';
import { button, checkFormScrollbar, chooseComputer, dialog, open, panel, referenceMessage, shot } from './webhooks-ui';
import { chooseProject, projectSelect } from './webhooks-forwarding';

const modes: Mode[] = ['local', 'remote', 'web'];
const sidebar = (page: Page) => page.locator('.app-sidebar, .desktop-sidebar').first();
const card = (page: Page) => page.getByRole('group', { name: 'Webhook', exact: true });
const save = (page: Page) => dialog(page).getByRole('button', { name: /^保\s*存$/ });
const inbox = (page: Page) => panel(page).getByRole('button', { name: /^收件箱/ });

async function fixtureEvent(page: Page, type: string, detail = local) {
  await page.evaluate(({ type, detail }) => {
    window.dispatchEvent(new CustomEvent('fixture-' + type, { detail }));
  }, { type, detail });
}

async function push(page: Page, fixture: HookFixture, mode: Mode, type = 'webhook-message') {
  if (mode !== 'web') return fixtureEvent(page, type);
  await expect.poll(() => !!fixture.pushWeb).toBe(true);
  fixture.pushWeb!(type);
}

async function createWithProject(page: Page, fixture: HookFixture, mode: Mode) {
  await button(panel(page), '创建 Webhook').click();
  const modal = dialog(page);
  await modal.getByRole('textbox').fill('Dot');
  await button(modal, '选择项目').click();
  await expect(modal.getByText('远程助手')).toBeVisible();
  await expect(modal.getByText('空项目')).toBeVisible();
  const search = modal.getByPlaceholder('搜索项目名称或目录');
  await search.fill('评审');
  await expect(modal.getByText('代码评审', { exact: true })).toBeVisible();
  await expect(modal.getByText('空项目')).toHaveCount(0);
  await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await shot(page, mode + '-project-search');
  await modal.getByText('代码评审', { exact: true }).click();
  await expect(button(modal, '选择项目')).toBeFocused();
  await expect(modal).toContainText('Office PC');
  await expect(modal.locator('code')).toHaveText(reviews);
  await shot(page, mode + '-project-new');
  await button(modal, '创建 Webhook').click();
  await expect(modal).toContainText(demoKey);
  await button(modal, '我已保存').click();
  expect(fixture.hooks[0]).toMatchObject({ deviceId: remote, defaultCwd: reviews });
  await button(panel(page), '列出项目').click();
  await expect(panel(page).locator('pre')).toContainText('"action": "project.list"');
  await shot(page, mode + '-project-guide');
}

async function editProject(page: Page, fixture: HookFixture, mode: Mode) {
  const root = panel(page);
  await button(root, '管理 Webhook').click();
  await button(root, '设置电脑和项目').click();
  const modal = dialog(page);
  await expect(modal.getByText('空项目')).toBeVisible();
  await expect(modal.getByText('远程助手')).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
  await shot(page, mode + '-project-edit');
  await modal.getByText('空项目').click();
  await save(page).click();
  await expect(root.getByText('D:\\Projects\\empty', { exact: true })).toBeVisible();
  expect(fixture.requests.filter(input => input.action === 'setProject')).toEqual([
    { action: 'setProject', id: fixture.hooks[0].id, cwd: 'D:\\Projects\\empty' },
  ]);
  await button(root, '设置电脑和项目').click();
  await button(modal, '不指定项目').click();
  await save(page).click();
  await expect(root.getByText('不指定项目')).toBeVisible();
  expect(fixture.hooks[0].defaultCwd).toBeUndefined();
}

async function checkCollapsedCount(page: Page, mode: Mode) {
  const toggle = page.locator(mode === 'web' ? '.main-menu-toggle:visible' : '.sidebar-collapse-button:visible');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const badge = button(sidebar(page), 'Webhook').locator('.lounge-nav-badge');
  await expect(badge).toHaveText('99');
  await expect(badge).toBeInViewport({ ratio: 1 });
  await shot(page, mode + '-collapsed-99');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

test('desktop top navigation shows the count in More features and the bell', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(remote);
  fixture.receive(105);
  await start(page, 'local', fixture);
  await page.evaluate(() => localStorage.setItem('codex-switch:navigation-style', 'top'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.notification-button:visible')).toHaveAttribute('aria-description', '99');
  await button(page, '更多功能').click();
  const tools = page.getByRole('group', { name: '更多功能', exact: true });
  const discover = button(tools, '发现');
  await expect(discover.locator('.lounge-nav-badge')).toHaveText('99');
  await discover.click();
  await expect(button(card(page), 'Webhook')).toHaveAttribute('aria-description', '99');
  await button(page, '更多功能').click();
  await expect(discover.locator('.lounge-nav-badge')).toBeVisible();
  await shot(page, 'local-toolbox-99');
});

for (const mode of modes) {
  test(mode + ' discards delayed project and thread results when the forwarding computer changes', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.create(remote, 'Dot', reviews);
    fixture.receive();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Set<string>();
    fixture.waitFor = request => {
      if (request.action !== 'targetConversations' && request.action !== 'projects') return;
      if (request.deviceId !== remote) return;
      waiting.add(request.action);
      return hold;
    };
    await open(page, mode, fixture);
    await button(panel(page), '追加到对话').click();
    const modal = dialog(page);
    const selection = modal.getByText(fixture.messages[0].title, { exact: true });
    try {
      await expect.poll(() => waiting.size).toBe(2);
      await expect(selection).toBeVisible();
      await chooseComputer(page, 'Studio PC');
      await expect(modal.getByText('整理反馈')).toBeVisible();
      await chooseProject(page, '远程助手');
      await modal.getByText('更新使用指南').click();
    } finally {
      release();
    }
    await expect.poll(() => fixture.requests.some(request =>
      request.action === 'targetConversations' && request.deviceId === remote)).toBe(true);
    fixture.hooks[0].defaultCwd = 'D:\\Projects\\sync';
    await push(page, fixture, mode, 'webhook-changed');
    await projectSelect(page).press('Enter');
    await expect(page.getByRole('option').filter({ hasText: '远程助手' })).toBeVisible();
    await expect(page.getByRole('option').filter({ hasText: '代码评审' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(modal.getByText('更新使用指南')).toBeVisible();
    await expect(modal.getByText('改进合并请求的检查流程')).toHaveCount(0);
    await expect(selection).toBeVisible();
    await expect(button(modal, '引用到草稿')).toBeEnabled();
    fixture.inactive.add(local);
    await push(page, fixture, mode, 'webhook-changed');
    await expect(button(modal, '引用到草稿')).toBeDisabled();
    await expect(modal.getByText('更新使用指南')).toHaveCount(0);
    fixture.inactive.clear();
    await push(page, fixture, mode, 'webhook-changed');
    await expect(modal.getByText('更新使用指南')).toBeVisible();
    await expect(button(modal, '引用到草稿')).toBeDisabled();
    await expect(selection).toBeVisible();
  });

  test(mode + ' uses legacy conversation lookup and never forwards on a previous account server', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.forwardTargets = false;
    fixture.create(remote, 'Dot', reviews);
    fixture.receive(2);
    await open(page, mode, fixture);
    const root = panel(page);
    const modal = dialog(page);
    await button(root, '新建对话').click();
    await expect(modal.getByRole('combobox', { name: '执行电脑' })).toBeDisabled();
    await expect(modal).toContainText('升级服务器后');
    await chooseProject(page, '空项目');
    await expect(modal.locator('code')).toHaveText('D:\\Projects\\empty');
    await shot(page, mode + '-forward-legacy');
    await expect(button(modal, '引用到草稿')).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await root.getByText('代码评审 · PR #43', { exact: true }).click();
    await button(root, '追加到对话').click();
    await expect(projectSelect(page)).toBeDisabled();
    await expect(modal.getByText('同步服务的异常处理')).toHaveCount(0);
    await modal.getByText('改进合并请求的检查流程').click();
    await referenceMessage(page, fixture, 1);
    expect(fixture.requests.some(request => request.action === 'conversations')).toBe(true);
    expect(fixture.requests.some(request => request.action === 'targetConversations')).toBe(false);
  });

  test(mode + ' selects projects across computers and defaults both forwarding flows', async ({ page }) => {
    const fixture = new HookFixture();
    await open(page, mode, fixture);
    await createWithProject(page, fixture, mode);
    fixture.receive();
    await push(page, fixture, mode);
    await expect(inbox(page)).toContainText('1');
    await inbox(page).click();
    await panel(page).getByRole('button', { name: /PR #42/ }).click();
    await button(panel(page), '新建对话').click();
    await expect(dialog(page).locator('code')).toHaveText(reviews);
    await expect(dialog(page)).toContainText('代码评审');
    await shot(page, mode + '-project-forward');
    await page.keyboard.press('Escape');
    await button(panel(page), '追加到对话').click();
    await expect(dialog(page).getByText('改进合并请求的检查流程')).toBeVisible();
    await expect(dialog(page).getByText('同步服务的异常处理')).toHaveCount(0);
    const lookup = fixture.requests.find(item => item.action === 'targetConversations');
    expect(lookup).toMatchObject({ id: fixture.messages[0].id, deviceId: remote, cwd: reviews });
    await shot(page, mode + '-project-append');
    await dialog(page).getByText('改进合并请求的检查流程').click();
    await expect(button(dialog(page), '引用到草稿')).toBeEnabled();
    fixture.hooks[0].defaultCwd = 'D:\\Projects\\sync';
    await push(page, fixture, mode, 'webhook-changed');
    await expect(dialog(page).getByText('同步服务的异常处理')).toBeVisible();
    await expect(dialog(page).getByText('改进合并请求的检查流程')).toHaveCount(0);
    await expect(button(dialog(page), '引用到草稿')).toBeDisabled();
    fixture.hooks[0].defaultCwd = reviews;
    await push(page, fixture, mode, 'webhook-changed');
    await expect(dialog(page).getByText('改进合并请求的检查流程')).toBeVisible();
    await expect(button(dialog(page), '引用到草稿')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await editProject(page, fixture, mode);
  });

  test(mode + ' updates the pinned and unpinned menu counts on delivery and silent edits', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.create(remote);
    await start(page, mode, fixture);
    const discover = button(sidebar(page), '发现');
    const item = button(card(page), 'Webhook');
    const badge = (name: string) => button(sidebar(page), name).locator('.lounge-nav-badge');
    await expect(item).toBeVisible();
    await expect(badge('发现')).toHaveCount(0);
    fixture.receive(102);
    await push(page, fixture, mode);
    await expect(badge('发现')).toHaveText('99');
    await expect(item).toHaveAttribute('aria-description', '99');
    await expect(page.getByText('收到一条 Webhook 消息')).toBeVisible();
    await item.scrollIntoViewIfNeeded();
    await shot(page, mode + '-alert-99');
    await card(page).locator('[aria-pressed=false]').click();
    await expect(discover).not.toHaveAttribute('aria-description', '99');
    await expect(badge('Webhook')).toHaveText('99');
    await button(sidebar(page), 'Webhook').click();
    await expect(inbox(page)).toContainText('99');
    await expect(inbox(page)).not.toContainText('+');
    await expect(page.getByText('收到一条 Webhook 消息')).toHaveCount(0);
    await shot(page, mode + '-menu-99');
    await checkCollapsedCount(page, mode);
    if (mode !== 'web') {
      const bell = page.locator('.notification-button:visible');
      await expect(bell).toHaveAttribute('aria-description', '99');
      await button(panel(page), '管理 Webhook').click();
      await bell.click();
      const entry = page.getByRole('button', { name: /Webhook.*99.*查看收件箱/ });
      await expect(entry).toBeVisible();
      await shot(page, mode + '-bell-99');
      await entry.click();
      await expect(inbox(page)).toHaveAttribute('aria-pressed', 'true');
    }
    fixture.receive(1);
    await push(page, fixture, mode, 'webhook-changed');
    await expect(badge('Webhook')).toHaveText('1');
    await expect(panel(page).getByRole('listitem').first()).toHaveAttribute('aria-setsize', '1');
    await panel(page).getByRole('button', { name: /PR #42/ }).click();
    await button(panel(page), '标记为已处理').click();
    await expect(badge('Webhook')).toHaveCount(0);
    await button(panel(page), '恢复待处理').click();
    await expect(badge('Webhook')).toHaveText('1');
    await shot(page, mode + '-menu-1');
    await button(panel(page), '删除').click();
    await dialog(page).getByRole('button', { name: /^删\s*除$/ }).click();
    await expect(badge('Webhook')).toHaveCount(0);
    await expect(page.locator('.notification-webhook-count')).toHaveCount(0);
    await shot(page, mode + '-menu-zero');
  });
}

test('desktop supplies saved, pinned and detached project preferences without exposing other account data',
  async ({ page }) => {
    const fixture = new HookFixture();
    await start(page, 'local', fixture);
    await page.evaluate(() => {
      localStorage.setItem('codex-switch:gui-projects', JSON.stringify([{ path: 'D:\\test', name: 'No history' }]));
      localStorage.setItem('codex-switch:gui', JSON.stringify({ projects: ['D:\\recent'],
        pinnedProjects: ['D:\\pinned'], projectOverrides: { detached: '' }, selected: 'private' }));
    });
    await fixtureEvent(page, 'webhook-projects', 'bad-id');
    await fixtureEvent(page, 'webhook-projects', remote);
    await expect.poll(() => fixture.catalogReply).toEqual({
      event: 'webhook-projects-' + remote, target: { kind: 'App' },
      payload: { projects: [{ name: 'No history', cwd: 'D:\\test' },
        { name: '', cwd: 'D:\\pinned' }, { name: '', cwd: 'D:\\recent' }], projectOverrides: { detached: '' } },
    });
  });

test('local and web simultaneously show both computers and keep the user’s selection during a push',
  async ({ page, context }) => {
    const fixture = new HookFixture();
    fixture.create(remote, 'Office');
    fixture.receive();
    const [office] = fixture.messages;
    fixture.create(local, 'Studio');
    fixture.receive();
    fixture.messages.push({ ...office, title: 'Office notice' });
    const web = await context.newPage();
    await open(page, 'local', fixture);
    await open(web, 'web', fixture);
    for (const client of [page, web]) {
      const root = panel(client);
      await expect(root.getByRole('article')).toContainText('Studio PC');
      await expect(root.locator('header')).toContainText('所有电脑共享');
      await expect(root.locator('header [aria-haspopup]')).toHaveCount(0);
      await expect(inbox(client)).toContainText('2');
    }
    await panel(page).getByText('Office notice').click();
    await expect(panel(page).getByRole('article')).toContainText('Office PC');
    await button(panel(page), '标记为已处理').click();
    await expect(inbox(page)).toContainText('1');
    await push(web, fixture, 'web', 'webhook-changed');
    await expect(inbox(web)).toContainText('1');
    await expect(panel(web).getByRole('article')).toContainText('Studio PC');
    await shot(page, 'local-shared');
    await shot(web, 'web-shared');
    await web.close();
  });

for (const mode of modes) for (const size of [14, 20]) for (const dark of [false, true]) {
  const variant = [mode, dark ? 'dark' : 'light', size].join('-');
  test(variant + ' keeps project search usable during loading and scrolls to the final directory', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.create(remote);
    fixture.receive(101);
    fixture.projects[remote] = Array.from({ length: 14 }, (_, index) =>
      ({ name: 'Team ' + (index + 1), cwd: 'D:\\Projects\\team-' + (index + 1) }));
    fixture.projectPageSize = 12;
    await open(page, mode, fixture, size, dark);
    await page.setViewportSize({ width: mode === 'web' ? 912 : 840, height: 750 });
    const root = panel(page);
    await button(root, '管理 Webhook').click();
    if (await root.locator('aside').isVisible()) await root.locator('aside').getByText('Dot').click();
    let ready!: () => void;
    fixture.loadingProjects = new Promise(resolve => { ready = resolve; });
    await button(root, '设置电脑和项目').click();
    const modal = dialog(page);
    const results = modal.getByRole('group', { name: 'Office PC' });
    await expect(results).toHaveAttribute('aria-busy', 'true');
    const search = modal.getByPlaceholder('搜索项目名称或目录');
    await search.fill('Team 14');
    await expect(search).toHaveValue('Team 14');
    ready();
    await expect(results.getByText('Team 14')).toBeVisible();
    const list = results.locator('..');
    const metrics = () => list.evaluate(element => ({
      overflows: element.scrollHeight > element.clientHeight + 1,
      width: getComputedStyle(element, '::-webkit-scrollbar').width,
      aligned: Math.abs(element.getBoundingClientRect().right
        - element.parentElement!.getBoundingClientRect().right) < 2,
      cropped: element.scrollWidth > element.clientWidth + 1,
    }));
    expect(await metrics()).toEqual({ overflows: false, aligned: true, width: '8px', cropped: false });
    await shot(page, variant + '-projects-fit');
    await search.fill('');
    await button(results, '加载更多').click();
    await expect(results.getByText('Team 14')).toBeVisible();
    expect((await metrics()).overflows).toBe(true);
    await expect(list).toHaveCSS('scrollbar-color', 'auto');
    await checkFormScrollbar(page);
    await list.hover();
    await page.mouse.wheel(0, 2600);
    await expect(results.getByText('Team 14')).toBeInViewport();
    await shot(page, variant + '-projects-overflow');
    await results.getByText('Team 14').click();
    await save(page).click();
    await expect(root.getByText('D:\\Projects\\team-14', { exact: true })).toBeVisible();
    if (mode !== 'web') {
      const overlap = await page.locator('.notification-button:visible').evaluate(button => {
        const icon = button.querySelector('svg')!.getBoundingClientRect();
        const count = button.querySelector('.notification-webhook-count')!.getBoundingClientRect();
        return { top: count.top, covered: (icon.right - count.left) / icon.width };
      });
      expect(overlap.top).toBeGreaterThanOrEqual(0);
      expect(overlap.covered).toBeLessThan(.45);
    }
    await shot(page, variant + '-project-saved');
  });
}
