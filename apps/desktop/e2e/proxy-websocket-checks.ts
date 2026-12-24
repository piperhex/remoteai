import { expect, type Page } from '@playwright/test';
import { testText } from '../../../scripts/i18n-fixture.mjs';

export const proxyCapture = (page: Page, state: string) => page.screenshot({
  path: `../../.codex-tmp/proxy-websockets/desktop-${state}.png`,
  animations: 'disabled', caret: 'initial',
});

export async function checkProxySettings(page: Page, remote: boolean, dark: boolean, font: number) {
  const name = `${remote ? 'remote' : 'local'}-${dark ? 'dark' : 'light'}-${font}`;
  const open = async () => {
    await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
    await page.getByRole('button', { name: /^(Agent Hub|Codex GUI) 设置$/ }).click();
    await page.getByRole('tab', { name: testText('client.proxyWebSocket.tab'), exact: true }).click();
  };
  await open();
  const hub = page.getByRole('switch', { name: testText('client.proxyWebSocket.agentHub') });
  const local = page.getByRole('switch', { name: testText('client.proxyWebSocket.local') });
  const idle = page.getByLabel(testText('client.proxyWebSocket.idleDisconnect'), { exact: true });
  await expect(hub).toBeEnabled();
  await expect(hub).toBeChecked();
  await expect(idle).toHaveValue('5');
  await expect(idle).toBeInViewport();
  if (remote) await expect(local).toBeChecked();
  await proxyCapture(page, name + '-default');
  await idle.fill('61');
  await idle.press('Enter');
  await expect(page.getByRole('alert')).toHaveText(testText('client.proxyWebSocket.idleInvalid'));
  await proxyCapture(page, name + '-invalid');
  await idle.fill('12');
  await expect(idle).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await idle.press('Enter');
  await expect(idle).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await hub.click();
  await expect(hub).not.toBeChecked();
  await expect(idle).toHaveCount(0);
  if (remote) {
    await expect(local).toBeChecked();
    await local.click();
    await expect(local).not.toBeChecked();
  }
  await expect(hub).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(local).toHaveCount(remote ? 1 : 0);
  const title = page.getByRole('heading', { name: testText('client.proxyWebSocket.agentHub') });
  await expect(title).toHaveCSS('font-size', font === 14 ? '12px' : '16px');
  await expect(title).toBeInViewport();
  const reuse = page.getByRole('switch', { name: testText('client.proxyImageReuse.agentHub') });
  const external = page.getByRole('switch', { name: testText('client.proxyImageReuse.local') });
  await expect(reuse).toBeChecked();
  await expect(external).toHaveCount(remote ? 1 : 0);
  if (remote) await expect(external).toBeChecked();
  await proxyCapture(page, name + '-off');
  await reuse.click();
  await expect(reuse).not.toBeChecked();
  await expect(hub).not.toBeChecked();
  if (remote) await expect(external).toBeChecked();
  await hub.click();
  await expect(hub).toBeChecked();
  await expect(idle).toHaveValue('12');
  if (remote) {
    await expect(local).not.toBeChecked();
    await expect(local).toBeInViewport();
    await proxyCapture(page, name + '-independent');
    await local.click();
    await expect(local).toBeChecked();
    await hub.click();
    await expect(hub).not.toBeChecked();
  }
  await page.locator('.ant-modal-close').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await open();
  await expect(hub).toBeEnabled();
  await expect(hub).toBeChecked({ checked: !remote });
  if (remote) {
    await expect(local).toBeChecked();
    await hub.click();
    await expect(hub).toBeChecked();
    await expect(local).toBeChecked();
  }
  await expect(reuse).not.toBeChecked();
  if (remote) {
    await external.click();
    await expect(external).not.toBeChecked();
  }
  await expect(idle).toHaveValue('12');
  await proxyCapture(page, name + '-on');
  await reuse.click();
  await expect(reuse).toBeChecked();
  if (remote) await expect(external).not.toBeChecked();
  await page.locator('.ant-modal-close').click();
  const draft = page.getByRole('textbox', { name: remote ? '聊天消息' : '本机草稿', exact: true });
  await draft.fill('检查光标');
  await draft.press('ArrowLeft');
  await expect(draft).toBeFocused();
  await expect(draft).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
}
