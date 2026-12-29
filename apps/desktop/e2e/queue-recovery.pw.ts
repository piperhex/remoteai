import { expect, test } from '@playwright/test';
import { modelSettingsBackend } from './model-settings-backend';
import type { QueuedMessage } from '../../../shared/conversation/types';

const draft: QueuedMessage = { id: 'retained', text: '引用 AI 回答：请继续检查局域网连接。', images: [],
  skills: [], model: 'first', effort: 'medium', access: 'read-only', needsReview: true,
  error: '发送失败，请重试。' };

for (const mode of ['local', 'desktop-remote', 'web']) {
  test(`${mode} recovers a stale queue and sends once without reloading`, async ({ page }, info) => {
    const backend = modelSettingsBackend();
    const empty = Object.fromEntries(Array.from({ length: 999 }, (_, index) => [`old-${index}`, []]));
    backend.updateQueue({ ...empty, a: [draft] });
    await backend.attach(page.context());
    await page.setViewportSize({ width: 1280, height: 900 });
    try {
      await page.goto(`/e2e/queue-recovery-harness.html?mode=${mode}`);
      await expect(page.getByRole('status', { name: '' }).filter({ hasText: '已连接' })).toBeVisible();
      await expect(page.getByText(draft.text, { exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${mode}-pending.png`), animations: 'disabled' });
      backend.updateQueue({ a: [draft], b: [{ ...draft, id: 'another-window', text: '另一窗口保留的消息' }] }, false);
      await page.getByRole('button', { name: '发送全部', exact: true }).click();
      await expect.poll(() => backend.sends.length).toBe(1);
      await expect.poll(() => Object.keys(backend.queue().threads)).toEqual(['b']);
      expect(backend.queue().threads.b.map(message => message.id)).toEqual(['another-window']);
      await expect(page.getByRole('button', { name: '发送全部', exact: true })).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByText(draft.text, { exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${mode}-sent.png`), animations: 'disabled' });
    } finally { backend.releaseUsage(); }
  });
}

test('a second open window receives queue removals through the shared event stream', async ({ browser }) => {
  const backend = modelSettingsBackend();
  backend.updateQueue({ a: [draft] });
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  await Promise.all(contexts.map(context => backend.attach(context)));
  const pages = await Promise.all(contexts.map(context => context.newPage()));
  try {
    await Promise.all(pages.map(page => page.goto('/e2e/queue-recovery-harness.html?mode=web')));
    await Promise.all(pages.map(page => expect(page.getByText(draft.text, { exact: true })).toBeVisible()));
    await pages[0].getByRole('button', { name: '发送全部', exact: true }).click();
    await expect.poll(() => backend.sends.length).toBe(1);
    await expect(pages[1].getByRole('button', { name: '发送全部', exact: true })).toHaveCount(0);
    expect(backend.sends).toHaveLength(1);
  } finally { backend.releaseUsage(); await Promise.all(contexts.map(context => context.close())); }
});
