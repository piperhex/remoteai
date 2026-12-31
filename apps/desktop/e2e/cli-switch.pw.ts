import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { draftText, localBackend, nativeShell } from './cli-gui-support';
import type { createCliGuiFixture } from './cli-gui-fixture';

const evidence = resolve('../../.codex-tmp/agenthub-unified/screens');
type Fixture = ReturnType<typeof createCliGuiFixture>;
type Engine = 'Codex' | 'Claude' | 'Gemini';
const seed = '当前项目的检查代号是雪松。';

async function start(page: Page, mode: string, narrow: boolean) {
  await mkdir(evidence, { recursive: true });
  await page.setViewportSize({ width: narrow ? 960 : 1440, height: narrow ? 900 : 980 });
  if (mode === 'local') await nativeShell(page);
  const fixture = await localBackend(page);
  fixture.codex({ operation: 'send', threadId: 'codex-history', text: seed });
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&native${narrow ? '&large&dark' : ''}`,
    { waitUntil: 'domcontentloaded' });
  const selector = page.locator('.cli-gui-engine:visible');
  await expect(selector).toContainText('Codex GUI', { timeout: 60_000 });
  if (mode !== 'local') await page.evaluate(text => {
    const fixture = Reflect.get(window, 'cliFixture') as Fixture;
    fixture.codex({ operation: 'send', threadId: 'codex-history', text });
  }, seed);
  const expand = page.getByRole('button', { name: /^(展开对话列表|打开聊天列表)$/ });
  if (await expand.isVisible()) await expand.click();
  const panel = page.locator('.cli-gui-codex-content:visible');
  const input = panel.locator('[contenteditable=true]:visible, textarea:visible').first();
  const native = page.getByRole('button', { name: '评审界面改动', exact: true });
  const read = async () => mode === 'local' ? { calls: fixture.calls, codexPrompts: fixture.codexPrompts }
    : page.evaluate(() => {
      const { calls, codexPrompts } = Reflect.get(window, 'cliFixture') as Fixture;
      return { calls, codexPrompts };
    });
  const screenshot = async (state: string) => {
    const name = [mode, narrow ? 'dark-large' : 'light', state].join('-');
    await page.screenshot({ path: resolve(evidence, name + '.png'), animations: 'disabled' });
  };
  return { fixture, input, panel, native, selector, read, screenshot };
}

async function choose(page: Page, engine: Engine, selector: Locator, menuOpen?: () => Promise<void>) {
  await selector.click();
  const choice = page.getByRole('menuitem', { name: engine + ' GUI', exact: true });
  await expect(choice).toBeEnabled();
  if (menuOpen) {
    await choice.hover();
    await expect(choice).toBeInViewport();
    await menuOpen();
  }
  await choice.click();
  await expect(selector).toContainText(engine + ' GUI');
}

async function approve(page: Page) {
  const allow = page.getByRole('button', { name: '允许这一次', exact: true });
  await expect(allow).toBeEnabled();
  await allow.click();
  await expect(allow).not.toBeVisible();
}

async function expectTimeline(panel: Locator, messages: string[]) {
  // Offscreen messages keep their row IDs but temporarily unmount their contents.
  const earlier = panel.getByRole('button', { name: '加载更早的消息', exact: true });
  // Scrolling to the paging button can itself load a page and unmount that button.
  const reveal = async (row: Locator) => {
    if (!await row.count() && await earlier.isVisible()) await earlier.dispatchEvent('click');
    await expect(row).toBeAttached();
  };
  await reveal(panel.locator('[data-message-id="user-codex-turn-0"]'));
  // Scrolling can insert the fixture's older standalone reply (id 0) between the turns under test.
  const rows = panel.locator('[data-message-id]:not([data-message-id$=":0"]):has(> [data-viewport-content])');
  await expect(rows).toHaveCount(messages.length * 2);
  const ids = await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-message-id')));
  const parts: string[] = [];
  // Returning to the bottom collapses the local window. Identify messages by ID across page changes.
  for (const id of ids.reverse()) {
    const row = panel.locator(`[data-message-id="${id}"] > [data-viewport-content]`);
    await reveal(row);
    await row.scrollIntoViewIfNeeded();
    await expect(row).toHaveAttribute('data-viewport-content', 'visible');
    parts.unshift(await row.innerText());
  }
  await rows.last().scrollIntoViewIfNeeded();
  await expect(panel).toContainText(messages.at(-1)!);
  const content = parts.join('\n');
  expect(content).not.toContain('agentHubHistory');
  expect(content).not.toContain('codex_gui_conversation_context');
  let previous = -1;
  for (const message of messages) {
    expect(content.indexOf(message), content).toBeGreaterThan(previous);
    expect(content.split(message)).toHaveLength(2);
    previous = content.indexOf(message);
  }
}

test('local: a missing Codex installation preserves the Claude draft until returning to Claude', async ({ page }) => {
  await localBackend(page, true, { codexReady: false });
  await page.goto('/e2e/cli-gui-harness.html?mode=local');
  const selector = page.locator('.cli-gui-engine:visible');
  await choose(page, 'Claude', selector);
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  await input.fill('Keep the current draft');
  const editor = await input.elementHandle();
  await choose(page, 'Codex', selector);
  await expect(page.getByRole('heading', { name: '开始使用 Agent Hub', exact: true })).toBeVisible();
  await choose(page, 'Claude', selector);
  expect(await input.evaluate((node, previous) => node === previous, editor)).toBe(true);
  expect(await draftText(input)).toBe('Keep the current draft');
});

for (const mode of ['local', 'remote', 'web']) {
  for (const narrow of [false, true]) {
    test(`${mode}: one composer and timeline across all six provider transitions ${narrow ? 'narrow' : 'wide'}`,
      async ({ page }) => {
        test.setTimeout(180_000);
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const { selector, native, input, panel, screenshot, read } = await start(page, mode, narrow);
        await native.click();
        await expect(panel).toContainText(seed);
        const editor = await input.elementHandle();
        const route: Engine[] = ['Claude', 'Gemini', 'Codex', 'Gemini', 'Claude', 'Codex'];
        const messages = [seed];
        for (const [index, engine] of route.entries()) {
          const text = `第 ${index + 1} 步，请继续检查。`;
          await input.fill(text);
          await choose(page, engine, selector, index === 0 ? () => screenshot('switch-menu') : undefined);
          expect(await input.evaluate((node, previous) => node === previous, editor)).toBe(true);
          expect(await draftText(input)).toBe(text);
          await expectTimeline(panel, messages);
          if (index === 0) {
            expect((await read()).calls.filter(call => call.action === 'create')).toHaveLength(0);
            await screenshot('claude-draft');
          }
          const send = panel.getByRole('button', { name: '发送消息', exact: true });
          await expect(send).toBeEnabled();
          await send.click();
          if (engine !== 'Codex') {
            await expect(panel.getByRole('button', { name: '允许这一次', exact: true })).toBeEnabled();
            if (index === 0) {
              await selector.click();
              await expect(page.getByRole('menuitem', { name: 'Gemini GUI' })).toBeDisabled();
              await page.getByRole('menuitem', { name: 'Claude GUI' }).hover();
              await screenshot('claude-approval');
              await page.keyboard.press('Escape');
            }
            await approve(page);
          }
          await expect.poll(() => draftText(input)).toBe('');
          messages.push(text);
          await expectTimeline(panel, messages);
          await expect(page.locator('[data-cli-thread]')).toHaveCount(2);
          if (index === 1 || index === 2) await screenshot(engine.toLowerCase() + '-history');
        }
        const { calls, codexPrompts } = await read();
        expect(calls.filter(call => call.action === 'switchThread')).toHaveLength(6);
        const creates = calls.filter(call => call.action === 'create');
        expect(creates).toHaveLength(2);
        expect(creates.map(call => call.cwd)).toEqual(['F:/projects/remoteai', 'F:/projects/remoteai']);
        const sends = calls.filter(call => call.action === 'send');
        expect(sends[0].context).toContain(seed);
        expect(sends[1].context).toContain(messages[1]);
        expect(sends[2].context).toContain(messages[3]);
        expect(sends[2].context).not.toContain(seed);
        expect(codexPrompts.at(-1)).toContain(messages[5]);
        expect(codexPrompts.at(-1)).not.toContain(messages[2]);
        await page.locator('[data-cli-thread="gemini-history"] button').click();
        await expect(panel).not.toContainText(seed);
        await native.click();
        await expect(selector).toContainText('Codex GUI');
        await expectTimeline(panel, messages);
        await screenshot('codex-reopened');
        expect(errors).toEqual([]);
      });
  }

  test(`${mode}: queued follow-ups keep Codex controls and stay bound to the running CLI`, async ({ page }) => {
    const { selector, input, panel, fixture, read, screenshot } = await start(page, mode, false);
    const messages = [{ id: '1', first: 1, last: 1, role: 'user' as const, text: '请检查项目。' },
      { id: '2', first: 2, last: 2, role: 'assistant' as const, text: '正在检查项目。' }];
    if (mode === 'local') fixture.setHistory('claude', messages, 'running');
    else await page.evaluate(items => (Reflect.get(window, 'cliFixture') as Fixture)
      .setHistory('claude', items, 'running'), messages);
    await page.locator('[data-cli-thread="claude-history"] button').click();
    await expect(panel).toContainText('正在检查项目。');
    for (const text of ['请补充测试。', '请同步说明。']) {
      await input.fill(text);
      await panel.getByRole('button', { name: mode === 'local' ? '加入待发送' : '发送消息', exact: true }).click();
      await expect.poll(() => draftText(input)).toBe('');
      await expect(input).toBeFocused();
      await expect(panel).toContainText(text);
    }
    expect((await read()).calls.filter(call => call.action === 'send' && call.enqueue)).toHaveLength(2);
    await selector.click();
    await expect(page.getByRole('menuitem', { name: 'Gemini GUI' })).toBeDisabled();
    await page.keyboard.press('Escape');
    if (mode !== 'local') await panel.getByRole('button', { name: '选择待发送消息：请同步说明。' }).click();
    await panel.getByRole('button', { name: '上移待发送消息' }).last().click();
    await expect.poll(async () => {
      const text = await panel.innerText();
      return text.indexOf('请同步说明。') < text.indexOf('请补充测试。');
    }).toBe(true);
    await screenshot('claude-queue');
    await panel.getByRole('button', { name: '编辑待发送消息' }).first().click();
    await expect.poll(() => draftText(input)).toBe('请同步说明。');
    await panel.getByRole('button', { name: '删除待发送消息' }).click();
    await expect(panel).not.toContainText('请补充测试。');
    expect((await read()).calls.filter(call => call.action === 'switchThread')).toHaveLength(0);
  });

  test(`${mode}: a rejected first send keeps text and image in the new conversation`, async ({ page }) => {
    const { selector, input, panel, read, screenshot } = await start(page, mode, false);
    let rejected = false;
    if (mode === 'local') await page.route('**/__codex_switch__/api/invoke', async route => {
      const { command, args } = route.request().postDataJSON();
      if (!rejected && command === 'cli_gui_request' && args.request.action === 'send') {
        rejected = true; await route.fulfill({ json: { ok: false, error: 'client.cliGui.connectionFailed' } });
      } else await route.fallback();
    });
    else await page.evaluate(() => (Reflect.get(window, 'cliFixture') as Fixture).failSendOnce());
    await input.fill('检查这张图片。');
    await input.evaluate(async element => {
      const canvas = document.createElement('canvas');
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!)));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([blob], 'example.png', { type: 'image/png' }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    const images = panel.locator(':is([aria-label="图片附件"], .chat-attachment-previews) img');
    await expect(images).toHaveCount(1);
    await choose(page, 'Claude', selector);
    await expect(images).toHaveCount(1);
    const submit = panel.getByRole('button', { name: '发送消息', exact: true });
    await submit.click();
    await expect(panel.getByRole('alert').first()).toBeVisible();
    await expect(submit).toBeEnabled();
    expect(await draftText(input)).toBe('检查这张图片。');
    await expect(images).toHaveCount(1);
    await screenshot('claude-retry');
    await choose(page, 'Gemini', selector);
    await expect(images).toHaveCount(1);
    expect(await draftText(input)).toBe('检查这张图片。');
    await submit.click();
    await approve(page);
    const calls = (await read()).calls;
    expect(calls.filter(call => call.action === 'create')).toHaveLength(2);
    expect(calls.filter(call => call.action === 'send').at(-1)).toMatchObject({
      engine: 'gemini', text: '检查这张图片。', images: [expect.stringMatching(/^data:image/)],
    });
  });

  test(`${mode}: a Claude-origin conversation never continues in the previous Codex thread`, async ({ page }) => {
    test.setTimeout(120_000);
    const { selector, native, input, panel, screenshot } = await start(page, mode, false);
    await native.click();
    await expect(panel).toContainText(seed);
    const row = page.locator('[data-cli-thread="claude-history"] button');
    await row.click();
    await expect(panel).toContainText('已读取项目说明');
    await input.fill('接着上面的项目说明继续。');
    await choose(page, 'Codex', selector);
    await expect(panel).not.toContainText(seed);
    await panel.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(panel).toContainText('Codex 已完成检查。');
    await expect(panel).toContainText('已读取项目说明');
    await expect(panel).not.toContainText(seed);
    await expect(row).toHaveAttribute('aria-current', 'page');
    await screenshot('claude-to-codex');
    await native.click();
    await expect(panel).toContainText(seed);
    await expect(panel).not.toContainText('接着上面的项目说明继续。');
    await row.click();
    await expect(panel).toContainText('接着上面的项目说明继续。');
    await expect(panel).not.toContainText(seed);
  });
}
