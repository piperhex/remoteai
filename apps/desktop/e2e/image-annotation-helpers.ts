import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';
import { expect, type Page } from '@playwright/test';

export async function localCommands(page: Page) {
  const source = await page.request.get('/src-tauri/icons/128x128.png').then(async response =>
    `data:image/png;base64,${(await response.body()).toString('base64')}`);
  const thread = { id: 'annotation', name: '图片标注', cwd: '', preview: '', updatedAt: 1,
    turns: [{ id: 'turn', status: 'completed', items: [
      { id: 'answer', type: 'agentMessage', text: `![界面截图](${source})` },
    ] }] };
  const sent: unknown[] = [];
  await hostedEventsFixture().route(page);
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args = {} } = route.request().postDataJSON();
    let result: unknown = {};
    if (command === 'codex_gui_connect') result = [];
    if (command === 'codex_gui_cli_status') result = { version: '0.166.0' };
    if (command === 'codex_gui_queue_read') result = { revision: 0, threads: {} };
    if (command === 'codex_gui_queue_save') result = args.snapshot;
    if (command === 'codex_gui_model_settings') result = { threadId: null, selection: null, revision: 0 };
    if (command === 'codex_gui_request') {
      const request = args.request;
      let data: unknown = { data: [], nextCursor: null };
      if (request.operation === 'list') data = { data: [thread], nextCursor: null };
      if (request.operation === 'read' || request.operation === 'resume') data = { thread };
      if (request.operation === 'recoveryList') data = { batchId: '', candidates: [] };
      if (request.operation === 'goals') data = { goals: [] };
      if (request.operation === 'models') data = { data: [{ id: 'test', model: 'test', displayName: 'GPT-6',
        isDefault: true, defaultReasoningEffort: 'high',
        supportedReasoningEfforts: [{ reasoningEffort: 'high', description: '' }] }], nextCursor: null };
      if (request.operation === 'send') {
        sent.push(request); data = { turn: { id: 'sent', status: 'inProgress', items: [] } };
      }
      result = { data };
    }
    await route.fulfill({ json: { ok: true, result } });
  });
  return { source, sent };
}

export async function draw(page: Page) {
  const editor = page.frameLocator('iframe[title="图片标注"]');
  await editor.getByRole('button', { name: '画笔', exact: true }).click();
  const box = await editor.locator('canvas').boundingBox();
  if (!box) throw new Error('Annotation canvas missing');
  await page.mouse.move(box.x + box.width * .25, box.y + box.height * .3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .65, box.y + box.height * .6, { steps: 12 });
  await page.mouse.up();
  await expect(editor.getByRole('button', { name: '撤销', exact: true })).toBeEnabled();
}

export async function expectDraftText(page: Page) {
  await expect.poll(() => page.getByRole('textbox', { name: /^(聊天)?消息$/ }).evaluate(element =>
    element instanceof HTMLTextAreaElement ? element.value : element.textContent)).toBe('请查看我圈出的内容');
}
