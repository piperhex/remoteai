import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localBackend, nativeShell } from './cli-gui-support';
import type { GuiEvent } from '../../../shared/conversation/types';
import type { ComputerUseProgress, ComputerUseSetup } from '../../../shared/conversation/computerUseSetup';

const evidence = resolve('../../.codex-tmp/computer-use-progress-evidence');
type Fixture = Window & {
  emitNativeTestEvent: (name: string, event: GuiEvent) => void;
  emitRemoteGuiEvent: (event: GuiEvent) => void;
  reportInstall: (progress: ComputerUseProgress) => void;
  finishInstall: () => void;
  setCliLanguage: (language: string) => void;
};
const downloading: ComputerUseProgress = { phase: 'downloading', downloaded: 7 * 1024 * 1024, total: 10 * 1024 * 1024 };
const meter = (page: Page) => page.locator('[data-computer-use-phase]');

async function capture(page: Page, name: string) {
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: resolve(evidence, name + '.png'), animations: 'disabled' });
}

async function checkProgress(page: Page, percent: number) {
  const progress = meter(page);
  await expect(progress).toContainText(percent + '%');
  await expect(progress.getByRole('progressbar')).toHaveAttribute('aria-valuenow', String(percent));
  expect(await progress.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
}

function hostEvents(page: Page, mode: string) {
  const emit = (params: ComputerUseSetup) => page.evaluate(({ params, mode }) => {
    const fixture = window as Fixture;
    const event = { method: 'computerUse/setup', params };
    if (mode === 'local') fixture.emitNativeTestEvent('codex-gui-event', event);
    else fixture.emitRemoteGuiEvent(event);
  }, { params, mode });
  const update = (computerUseProgress: ComputerUseProgress) =>
    emit({ computerUseSetup: 'installing', computerUseProgress });
  return { emit, update };
}

async function checkInstallation(page: Page, name: string, { emit, update }: ReturnType<typeof hostEvents>) {
  await emit({ computerUseSetup: 'ready' });
  await expect(meter(page)).toHaveCount(0);
  await update({ phase: 'preparing' });
  await checkProgress(page, 0);
  await update({ ...downloading, downloaded: 1024 * 1024 });
  await checkProgress(page, 13);
  await update(downloading);
  await checkProgress(page, 61);
  await expect(page.getByText(/正在安装电脑助手/)).toBeVisible();
  await capture(page, name + '-download');
  const composer = page.locator('[contenteditable=true]:visible, .chat-composer textarea:visible, '
    + 'textarea.cli-gui-input:visible').first();
  await composer.fill('保留这条草稿');
  for (const [phase, percent] of [['verifying', 85], ['installing', 90], ['configuring', 97]] as const) {
    await update({ phase });
    await checkProgress(page, percent);
    await capture(page, name + '-' + phase);
  }
  await expect(meter(page)).toContainText('正在保存');
  await emit({ computerUseSetup: 'ready' });
  await checkProgress(page, 100);
  await capture(page, name + '-ready');
  await expect(meter(page)).toHaveCount(0);
  await expect(composer).toBeFocused();
  expect(await composer.evaluate(node => node instanceof HTMLTextAreaElement ? node.value : node.textContent))
    .toBe('保留这条草稿');
}

async function checkRetry(page: Page, name: string, { emit, update }: ReturnType<typeof hostEvents>) {
  await update({ phase: 'downloading', downloaded: 4 * 1024 * 1024 });
  await checkProgress(page, 5);
  await expect(meter(page)).toContainText('4.0 MB');
  await capture(page, name + '-unknown-size');
  await emit({ computerUseSetup: 'failed' });
  await expect(meter(page)).toHaveCount(0);
  await expect(page.getByText(/电脑助手安装未完成/)).toBeVisible();
  await capture(page, name + '-failed');
  await page.locator('.ant-alert-warning .ant-alert-close-icon').click();
  await expect(page.getByText(/电脑助手安装未完成/)).toHaveCount(0);
  await emit({ computerUseSetup: 'installing' });
  await expect(page.getByText(/正在安装电脑助手/)).toBeVisible();
  await expect(meter(page)).toHaveCount(0);
  await update({ phase: 'preparing' });
  await checkProgress(page, 0);
  await capture(page, name + '-preparing');
}

test('the first local connection shows progress before chat startup returns', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await nativeShell(page);
  const backend = await localBackend(page);
  let connecting = false;
  let finish!: () => void;
  const setup = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/__codex_switch__/api/invoke', async route => {
    if (route.request().postDataJSON().command === 'codex_gui_connect') {
      connecting = true;
      await setup;
    }
    await route.fallback();
  });
  try {
    await page.goto('/e2e/cli-gui-harness.html?mode=local&native');
    await expect.poll(() => connecting, { timeout: 30_000 }).toBe(true);
    const host = hostEvents(page, 'local');
    await host.update({ phase: 'preparing' });
    await checkProgress(page, 0);
    await host.update(downloading);
    await checkProgress(page, 61);
    await capture(page, 'local-light-14px-first-connection');
    expect(backend.commands).not.toContain('codex_gui_connect');
    await host.emit({ computerUseSetup: 'ready' });
    await checkProgress(page, 100);
  } finally {
    finish();
  }
  await expect.poll(() => backend.commands).toContain('codex_gui_connect');
  await expect(meter(page)).toHaveCount(0);
});

for (const mode of ['local', 'remote', 'web']) {
  for (const large of [false, true]) {
    const name = mode + (large ? '-dark-20px-narrow' : '-light-14px');
    test(name + ' shows setup progress, preserves drafts and clears stale progress', async ({ page }) => {
      await page.setViewportSize(large ? { width: 930, height: 840 } : { width: 1440, height: 900 });
      if (mode === 'local') await nativeShell(page);
      const backend = await localBackend(page);
      await page.goto('/e2e/cli-gui-harness.html?mode=' + mode + '&native' + (large ? '&large&dark' : ''));
      if (mode === 'local') await expect.poll(() => backend.commands).toContain('codex_gui_connect');
      await expect(page.locator('.cli-gui-codex-content')).toBeVisible();
      const host = hostEvents(page, mode);
      await checkInstallation(page, name, host);
      await checkRetry(page, name, host);
      if (large) {
        for (const language of ['ru', 'en', 'ja']) {
          await page.evaluate(lang => (window as Fixture).setCliLanguage(lang), language);
          await expect(page.getByText(/正在安装电脑助手/)).toHaveCount(0);
          await checkProgress(page, 0);
        }
        await capture(page, name + '-preparing-ja');
      }
      if (mode !== 'local') expect(backend.commands).not.toContain('computer_use_action');
    });
  }
}

for (const operation of ['install', 'repair']) {
  test('plugin card tracks ' + operation + ' until the action completes', async ({ page }) => {
    const repair = operation === 'repair';
    const name = repair ? 'local-plugin-dark-20px-repair' : 'local-plugin-light-14px-install';
    await page.setViewportSize({ width: 420, height: 680 });
    await page.route('https://fonts.googleapis.com/**', route => route.abort());
    await page.goto('/e2e/computer-use-admin-harness.html?gui&plain&state=' + operation
      + (repair ? '&dark&font=20' : ''));
    const button = page.getByRole('button', { name: repair ? '修复' : '安装', exact: true });
    await button.click();
    await checkProgress(page, 0);
    await page.evaluate(progress => (window as Fixture).reportInstall(progress), downloading);
    await checkProgress(page, 61);
    await expect(page.locator('.skill-card button').first()).toBeDisabled();
    const description = page.locator('.skill-card-body > p');
    expect(await description.evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
    await capture(page, name);
    await page.evaluate(() => (window as Fixture).finishInstall());
    await checkProgress(page, 100);
    await capture(page, name + '-ready');
    await expect(meter(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '停用', exact: true })).toBeEnabled();
  });
}
