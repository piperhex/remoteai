import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localBackend, nativeShell } from './cli-gui-support';
import { runningFixtureMetrics, runningFixtureThreads } from './running-conversations-fixture';
import type { RunningAgent } from '../../../shared/conversation/runningAgents/model';

const evidence = resolve('../../.codex-tmp/running-agents');
const frontend: RunningAgent = {
  id: 'frontend', parentId: 'running-0', rootTurnId: 'turn-0', path: '/root/frontend', nickname: 'Ada',
  model: 'gpt-6', reasoningEffort: 'high', elapsedMs: 155000, totalTokens: 18200,
  status: 'running', metrics: { ...runningFixtureMetrics('running-0'),
    totalFirstTokenTimeMs: 1600, firstTokenRequestCount: 2 },
  activity: { message: '正在修改登录页面，调整输入框和登录按钮的间距。', toolCount: 12, fileCount: 3,
    files: ['LoginForm.tsx', 'LoginForm.module.less', 'LoginForm.test.tsx'], activeTool: 'fileChange' },
};
const backend: RunningAgent = {
  ...frontend, id: 'backend', path: '/root/backend', nickname: 'Lin', reasoningEffort: 'medium',
  status: 'completed', elapsedMs: 104000, totalTokens: 9500, metrics: runningFixtureMetrics('running-1'),
  activity: { message: '登录接口校验通过。', toolCount: 8, fileCount: 1, files: ['session.ts'], activeTool: null },
};

async function agentFeed(page: Page, mode: string) {
  let agents = [frontend, backend];
  const watches = new Map<string, string[]>();
  const readAgents = async (ids: string[]) => agents.filter(agent => ids.includes(agent.parentId));
  const publish = async (watchId: string, ids: string[]) => {
    const data = await readAgents(ids);
    await page.evaluate(({ local, payload }) => {
      if (local) Reflect.get(window, 'emitNativeTestEvent')('gui-tool-updated', payload);
      else Reflect.get(window, 'emitRemoteGuiEvent')({ method: 'guiTool/updated', params: payload });
    }, { local: mode === 'local', payload: { watchId, data } });
  };
  const watchAgents = async (watchId: string, ids?: string[]) => {
    if (!ids) { watches.delete(watchId); return; }
    watches.set(watchId, ids);
    await publish(watchId, ids);
  };
  const threads = runningFixtureThreads().slice(0, 2);
  await localBackend(page, true, { threads, readAgents, watchAgents });
  if (mode === 'local') await nativeShell(page);
  await page.route('**/__running_agents__', async route => {
    const { operation, watchId, input, threadIds } = route.request().postDataJSON();
    if (operation === 'runningAgents') return route.fulfill({ json: await readAgents(threadIds) });
    const watching = input?.operation === 'runningAgents';
    if (watching || operation === 'guiToolUnwatch') await watchAgents(watchId, input?.threadIds);
    await route.fulfill({ json: { watching } });
  });
  return {
    get agents() { return agents; },
    async update(next: RunningAgent[]) {
      agents = next;
      for (const [id, ids] of watches) await publish(id, ids);
    },
  };
}

async function openPanel(page: Page, mode: string, theme: string, size: number) {
  await mkdir(evidence, { recursive: true });
  await page.setViewportSize({ width: size === 14 ? 1440 : 960, height: 900 });
  const data = await agentFeed(page, mode);
  const label = [mode, theme, size + 'px'].join('-');
  const capture = async (state: string) => {
    await page.screenshot({ path: resolve(evidence, label + '-' + state + '.png'), animations: 'disabled' });
  };
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/e2e/cli-gui-harness.html?mode=' + mode + '&running&agents' + (mode === 'local' ? '&native' : '')
    + (theme === 'dark' ? '&dark' : '') + (size === 24 ? '&maximum' : size === 20 ? '&large' : ''));
  const panel = page.locator('[data-running-conversations]');
  const list = panel.locator('[data-running-conversations-list]');
  const toggle = panel.locator('[data-agent-toggle]');
  const rows = panel.locator('[data-running-agent]');
  const details = panel.locator('[data-agent-details]');
  await expect(toggle).toHaveCount(1, { timeout: 15_000 });
  return { panel, list, toggle, rows, details, data, capture, errors };
}

async function checkProjectTypography(list: Locator) {
  const result = await list.evaluate(element => {
    const project = element.querySelector('[data-running-project]')!;
    const toggle = element.querySelector('[data-agent-toggle]')!;
    const label = toggle.firstElementChild!;
    const group = element.querySelector('[data-agent-group]')!;
    const text = Array.from(group.querySelectorAll('button, span, strong'));
    const sizes = new Set(text.map(node => getComputedStyle(node).fontSize));
    const next = group.parentElement!.nextElementSibling!;
    return { project: getComputedStyle(project).fontSize, sizes: [...sizes],
      label: label.textContent, icons: toggle.querySelectorAll(':scope > svg').length,
      offset: Math.abs(project.getBoundingClientRect().left - label.getBoundingClientRect().left),
      separator: getComputedStyle(next, '::before').content };
  });
  expect(result.sizes).toEqual([result.project]);
  expect(result.label).toBe('SubAgents');
  expect(result.icons).toBe(1);
  expect(result.offset).toBeLessThan(.1);
  expect(result.separator).toBe('none');
}

async function checkOverflow(page: Page, view: Awaited<ReturnType<typeof openPanel>>) {
  const { data, rows, list, toggle, details, capture, panel } = view;
  const mean = panel.locator('[data-running-average]');
  await data.update([frontend, { ...backend, metrics: runningFixtureMetrics('running-3') },
    ...Array.from({ length: 8 }, (_, i): RunningAgent => ({ ...backend, id: 'agent-' + i,
      path: '/root/backend/integration_test_' + i, metrics: null,
      status: i % 2 === 0 ? 'waitingOnApproval' : 'failed', elapsedMs: 4550000 }))]);
  await expect(rows).toHaveCount(10);
  await expect(toggle).toContainText('24.0 TPS');
  await expect(mean).toHaveText('60.0 TPS');
  expect(await list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  await rows.last().scrollIntoViewIfNeeded();
  await rows.last().hover();
  await expect(details).toContainText('backend/integration_test_7');
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const last = (await details.boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(889);
  await capture('scrolled');
  await data.update(data.agents.map(agent => agent.id === 'agent-7'
    ? { ...agent, activity: { ...backend.activity!, message: '详细的测试进度。'.repeat(68),
      files: ['session.ts', 'tokens.ts', 'profile.ts', 'accounts.ts'], fileCount: 6 } } : agent));
  await expect(details).toContainText('另有 2 个文件');
  await details.hover();
  expect(await details.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  await page.mouse.wheel(0, 3200);
  await expect.poll(() => details.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
  await capture('details-bottom');
  await page.mouse.move(5, 5);
  await expect(details).toHaveCount(0);
}

for (const mode of ['local', 'remote', 'web']) {
  for (const theme of ['light', 'dark']) for (const size of [14, 20]) {
    test(`${mode} ${theme} ${size}px: nested agent rows and left-hand details`, async ({ page }) => {
      const view = await openPanel(page, mode, theme, size);
      const { panel, list, toggle, rows, details, data, capture, errors } = view;
      await expect(toggle).toContainText('SubAgents2');
      await expect(toggle.locator('[data-agent-average]')).toHaveText('60.0 TPS');
      const mean = panel.locator('[data-running-average]');
      await expect(mean).toHaveText('60.0 TPS');
      await expect(rows).toHaveCount(0);
      await checkProjectTypography(list);
      await capture('summary');
      const current = await list.locator('[aria-current]').allTextContents();
      await toggle.click();
      await expect(rows).toHaveCount(2);
      await checkProjectTypography(list);
      await expect(rows.first()).toContainText('frontendGPT-6 · high');
      await expect(rows.first()).toContainText('正在修改登录页面');
      await expect(rows.first()).toContainText('12 次工具调用3 个文件18.2k Tokens');
      await expect(rows.last()).toContainText('01:44');
      expect(await list.locator('[aria-current]').allTextContents()).toEqual(current);
      expect(await list.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
      await capture('expanded');
      await rows.first().hover();
      await expect(details).toContainText('LoginForm.module.less');
      await expect(details).toContainText('48.0 TPS');
      await expect(details).toContainText('18,200');
      await expect(details).toContainText('0.80秒');
      await expect(details).toContainText('12 次工具调用');
      const card = (await details.boundingBox())!;
      const box = (await panel.boundingBox())!;
      expect(card.x).toBeGreaterThanOrEqual(11);
      expect(card.x + card.width).toBeLessThan(box.x);
      expect(card.y + card.height).toBeLessThanOrEqual(889);
      expect(await details.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
      expect(await details.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
      expect(await list.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').width)).toBe('8px');
      await capture('details');
      await details.hover();
      await expect(details).toBeVisible();
      await rows.last().hover();
      await expect(details).toContainText('session.ts');
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);
      await checkOverflow(page, view);
      await toggle.click();
      await expect(rows).toHaveCount(0);
      await data.update([]);
      await expect(toggle).toHaveCount(0);
      await expect(mean).toHaveText('60.0 TPS');
      expect(errors).toEqual([]);
    });
  }
}

test('switches languages while the panel is open and keeps independent groups for two parents', async ({ page }) => {
  const { data, rows, toggle, details, capture, errors } = await openPanel(page, 'web', 'light', 20);
  await toggle.click();
  await data.update([frontend, { ...backend, id: 'long', parentId: 'running-1', rootTurnId: 'turn-1',
    status: 'waitingOnUserInput', model: 'gpt-6-something-with-a-very-long-name', metrics: null,
    path: '/root/very_long_subagent_name_with_a_suffix', totalTokens: null }]);
  await expect(toggle).toHaveCount(2);
  await expect(toggle.nth(1)).toContainText('— TPS');
  await toggle.nth(1).click();
  await expect(rows).toHaveCount(2);
  await rows.last().hover();
  for (const [language, update] of [['en', 'Latest update'], ['ja', '最新の進捗'],
    ['ru', 'Последнее действие'], ['zh', '最近动态']]) {
    await page.evaluate(lang => (window as unknown as { setRunningLanguage(value: string): void })
      .setRunningLanguage(lang), language);
    await expect(toggle.first()).toContainText('SubAgents');
    await expect(details).toContainText(update);
    expect(await details.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await rows.last().evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await capture(language);
  }
  await toggle.first().click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-running-agent', 'long');
  expect(errors).toEqual([]);
});

test.describe('agent updates', () => {
  test.use({ deviceScaleFactor: 1.6 });
  for (const mode of ['local', 'remote', 'web']) {
    test(mode + ' keeps the group open for updates and resets it for a new turn', async ({ page }) => {
      const { panel, list, toggle, rows, data, details } = await openPanel(page, mode, 'light', 14);
      const capturePanel = async (name: string) => {
        const box = (await panel.boundingBox())!;
        const left = (await details.isVisible()) ? (await details.boundingBox())! : box;
        const clip = { x: left.x - 14, y: Math.min(left.y, box.y) - 14,
          width: box.x + box.width - left.x + 28, height: Math.max(box.height, left.height) + 28 };
        await page.screenshot({ clip, path: resolve(evidence, mode + '-light-14px-panel-' + name + '.png'),
          animations: 'disabled' });
      };
      await expect(panel.locator('[data-running-average]')).toHaveText('60.0 TPS');
      await capturePanel('summary');
      await toggle.click();
      await page.mouse.move(5, 5);
      await checkProjectTypography(list);
      await capturePanel('expanded');
      await rows.first().hover();
      await expect(details).toContainText('LoginForm.tsx');
      await capturePanel('details');
      await data.update([{ ...frontend, status: 'waitingOnApproval' }, backend]);
      await expect(details).toContainText('等待审批');
      await expect(rows.first()).toHaveAttribute('data-status', 'waitingOnApproval');
      await data.update([{ ...frontend, rootTurnId: 'new-turn', elapsedMs: null, status: 'pendingInit',
        activity: null, metrics: null, totalTokens: null }]);
      await expect(details).toHaveCount(0);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      await expect(rows.first()).toContainText('正在启动');
      await expect(rows.first()).not.toContainText('Tokens');
    });
  }
});

test.describe('touch and keyboard', () => {
  test.use({ hasTouch: true });
  test('maximum size in a narrow window supports tap, keyboard and disappearing tasks', async ({ page }) => {
    const { panel, list, rows, toggle, data, details, capture, errors } = await openPanel(page, 'local', 'dark', 24);
    await page.setViewportSize({ width: 790, height: 668 });
    await toggle.tap();
    await checkProjectTypography(list);
    await rows.first().tap();
    await expect(details).toContainText('LoginForm.tsx');
    const card = (await details.boundingBox())!;
    expect(card.x + card.width).toBeLessThan((await panel.boundingBox())!.x);
    expect(await details.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await capture('tap');
    await page.touchscreen.tap(4, 4);
    await expect(details).toHaveCount(0);
    await toggle.focus();
    await page.keyboard.press('Tab');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(details).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(rows.first()).toBeFocused();
    await expect(details).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(details).toContainText('session.ts');
    await data.update([frontend]);
    await expect(details).toHaveCount(0);
    await expect(rows).toHaveCount(1);
    expect(errors).toEqual([]);
  });
});
