import { expect, type Page } from '@playwright/test';

interface RefreshFixture {
  count: () => Promise<number>;
  delay: (milliseconds: number) => Promise<void>;
  timeout: () => Promise<void>;
  screenshot: (state: string) => Promise<void>;
  openMobileSettings?: () => Promise<void>;
}

/** The second click has to reach the host before the delayed response to the first one. */
export async function checkModelRefresh(page: Page, fixture: RefreshFixture) {
  const input = page.getByRole('textbox', { name: '聊天消息', exact: true });
  const send = page.getByRole('button', { name: '发送消息', exact: true });
  await input.fill('刷新后继续发送');
  await expect(send).toBeEnabled({ timeout: 20_000 });
  if (fixture.openMobileSettings) {
    await fixture.openMobileSettings();
    await page.getByRole('button', { name: '设置模型', exact: true }).click();
  } else {
    await page.getByRole('button', { name: /^模型与推理强度/ }).click();
    await page.getByRole('button', { name: '选择模型', exact: true }).click();
  }
  const refresh = page.getByRole('button', { name: '刷新模型', exact: true });
  await expect(refresh).toBeEnabled();
  const before = await fixture.count();
  await fixture.delay(5000);
  await refresh.click();
  await expect.poll(fixture.count).toBe(before + 1);
  const busy = page.locator('button[aria-busy="true"]').filter({ has: page.locator('svg') });
  await expect(busy).toBeEnabled();
  await fixture.screenshot('busy');
  await fixture.delay(0);
  await busy.click();
  await expect.poll(fixture.count).toBe(before + 2);
  await expect(refresh).toBeEnabled();
  await fixture.timeout();
  await expect(page.getByText('模型加载超时，请重试。', { exact: true }).first()).toBeVisible();
  const choice = page.getByRole(fixture.openMobileSettings ? 'radio' : 'menuitemradio', { name: '测试模型' });
  await expect(choice).toBeEnabled();
  await fixture.screenshot('timeout');
  if (!fixture.openMobileSettings) await expect(send).toBeEnabled();
  await refresh.last().click();
  await expect.poll(fixture.count).toBe(before + 3);
  await expect(page.getByText('模型加载超时，请重试。', { exact: true })).toHaveCount(0);
}
