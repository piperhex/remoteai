import { expect, type Page } from '@playwright/test';
import './chat-harness-types';

/** Route each choice through the connected computer and leave its regular update flow available. */
export async function checkRemoteCliVersion(page: Page, host: Page, link: 'p2p' | 'relay') {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const menu = page.locator('.ant-popover-inner:visible');
  const trigger = button('远程 Codex CLI 更新');
  await expect(trigger).toHaveText('');
  await trigger.click();
  await expect(menu.getByRole('heading')).toHaveText('Codex 0.155.0');
  await button('暂停更新').click();
  await expect(menu).toContainText('已暂停自动更新');
  await button('选择历史版本').click();
  await menu.getByText('0.154.0', { exact: true }).click();
  await button('固定为 0.154.0').click();
  await expect(menu).toContainText('已固定为 0.154.0');
  await expect(page.locator('.cli-gui-engine:visible')).toContainText('0.154.0');
  await expect(button('检查版本')).toHaveCount(0);
  await page.screenshot({ path: `../../.artifacts/agenthub-cli-versions/screens/remote-${link}-pinned.png`,
    animations: 'disabled', caret: 'initial' });
  await button('恢复自动更新').click();
  await expect(menu).toContainText('自动更新已开启');
  await expect(button('检查版本')).toBeEnabled();
  await trigger.click();
  const choices = await host.evaluate(() => window.chatTest.demoState().operations
    .filter(item => item.operation === 'guiCliSetPolicy').map(item => item.policy));
  expect(choices).toEqual([{ mode: 'paused' }, { mode: 'pinned', version: '0.154.0' }, { mode: 'automatic' }]);
  return trigger;
}
