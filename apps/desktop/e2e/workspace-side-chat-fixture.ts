import type { GuiEvent, Item, Model, Thread, Turn } from '../../../shared/conversation/types';
import { activityDetails, activityItems, activityQuestion, runningQuestion }
  from '../../../shared/testing/sideChatActivity.mjs';
import type { SideChatClient, SideChatRequest } from '../../../shared/conversation/sideChat/protocol';
import defaults from '../src/modelReasoningDefaults.json' with { type: 'json' };

export { activityQuestion, runningQuestion };

const sideChatModel: Model = { id: 'model-b', model: 'model-b', displayName: 'GPT-6 Mini',
  isDefault: false, defaultReasoningEffort: 'low', inputModalities: ['text', 'image'],
  supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Low' }] };

const persistentAstra: Model = { ...sideChatModel, id: 'gpt-6.3-astra', model: 'gpt-6.3-astra',
  displayName: 'GPT-6.3-Astra', defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: defaults['gpt-6.3-astra'].map(reasoningEffort => ({ reasoningEffort, description: '' })) };

export const persistentQuestion = '在独立工作树中检查代码有什么好处？';
export const approvalQuestion = '请帮我改一下文件。';

export function sideChatModels(models: Model[], extended: boolean) {
  const extras = Array.from({ length: extended ? 30 : 0 }, (_, index) => ({
    ...sideChatModel, id: 'extra-' + index, model: 'extra-' + index, displayName: 'Test model ' + (index + 1),
  }));
  return [...models, sideChatModel, persistentAstra, ...extras];
}

export const mainSideChatThread: Thread = {
  id: 'codex-history', name: '评审界面改动', preview: '评审界面改动', cwd: 'F:/projects/remoteai',
  updatedAt: Math.floor(Date.now() / 1000), status: { type: 'active' },
  turns: [{ id: 'main-running', status: 'inProgress', startedAt: Math.floor(Date.now() / 1000), items: [
    { type: 'userMessage', id: 'task', content: [{ type: 'text', text: '帮我评审这次界面改动，先检查布局和交互。' }] },
    { type: 'agentMessage', id: 'progress', text: '我会先在独立的工作树里查看改动，保留当前目录里的编辑。' },
  ] }],
};

const listeners = new Set<(event: GuiEvent) => void>();
const records = new Map<string, { parent: string; name: string; turns: Turn[]; approval?: GuiEvent }>();
let nextId = 0;

// Local IPC fixtures share a Playwright worker. Browser fixtures get a fresh page per test.
export function resetSideChatFixture() {
  records.clear();
  nextId = 0;
}

export function sideToolDetails(target: NonNullable<Item['detailsRef']>) {
  return activityDetails(target.threadId, records.get(target.threadId)?.turns ?? [], target);
}

function publish(request: SideChatRequest, method: string, turn: Turn) {
  if (!('sideId' in request)) throw new Error('Missing side ID');
  const threadId = request.threadId;
  const sideChat = { method, params: { threadId: request.sideId, turn: structuredClone(turn) } };
  for (const listener of listeners) listener({ method: 'thread/sideChat', params: { threadId, sideChat } });
}

function historyPage(request: SideChatRequest) {
  if (request.action === 'list') {
    const offset = request.cursor ? 30 : 0;
    const data = Array.from({ length: offset ? 2 : 30 }, (_, i) => ({
      id: 'history-' + (offset + i), name: '工作树使用问题 ' + (offset + i + 1), updatedAt: Math.floor(Date.now() / 1000) - i,
    }));
    return { supported: true, data, nextCursor: offset ? null : 'more' };
  }
  if (request.action === 'read') {
    const turns: Turn[] = Array.from({ length: 12 }, (_, i) => {
      const id = String(i + (request.cursor ? 1 : 13));
      return { id, status: 'completed', items: [
        { type: 'userMessage', id: 'q-' + id, content: [{ type: 'text', text: '第 ' + id + ' 个问题' }] },
        { type: 'agentMessage', id: 'a-' + id, text: '工作树是同一个仓库的另一份工作目录。' },
      ] };
    });
    return { thread: { id: request.sideId, turns }, nextCursor: request.cursor ? null : 'before' };
  }
  throw new Error('Read only fixture');
}

function respond(request: SideChatRequest) {
  if (typeof location !== 'undefined' && location.search.includes('many')) return historyPage(request);
  const { action, threadId } = request;
  if (action === 'list') {
    if (typeof location !== 'undefined' && location.search.includes('unsupported')) return { supported: false };
    const data = Array.from(records, ([id, record]) => ({ ...record, id, updatedAt: Math.floor(Date.now() / 1000) }))
      .filter(entry => entry.parent === threadId).reverse();
    return { supported: true, data, nextCursor: null };
  }
  if (action === 'create') {
    const id = 'side-' + ++nextId;
    if (typeof document !== 'undefined') document.body.dataset.created = String(nextId);
    records.set(id, { parent: threadId, name: '', turns: [] });
    return { supported: true, id };
  }
  const record = records.get(request.sideId);
  if (!record || record.parent !== threadId) throw new Error('Invalid parent');
  if (action === 'read') return { thread: { id: request.sideId, turns: record.turns }, nextCursor: null,
    approvals: record.approval ? [record.approval] : [] };
  if (action === 'respond') {
    if (!record.approval || record.approval.id !== request.requestId) throw new Error('Wrong approval');
    record.approval = undefined;
    const turn = record.turns.at(-1)!;
    turn.status = 'completed';
    turn.items.push({ id: 'reply', type: 'agentMessage',
      text: request.decision === 'accept' ? '已更新文件。' : '没有更改文件。' });
    publish(request, 'turn/completed', turn);
    return {};
  }
  if (action === 'interrupt') {
    const turn = record.turns.at(-1)!;
    if (turn.id !== request.turnId) throw new Error('Wrong turn');
    turn.status = 'interrupted';
    record.approval = undefined;
    publish(request, 'turn/completed', turn);
    if (typeof document !== 'undefined') document.body.dataset.interrupted = request.sideId;
    return {};
  }
  if (threadId !== mainSideChatThread.id && (request.model !== 'fixture' || request.effort !== 'medium')) {
    throw new Error('Wrong model');
  }
  if (request.text === '发送失败') throw new Error('Offline');
  if (request.text === persistentQuestion && (request.model !== persistentAstra.model
    || request.effort !== 'persistent')) throw new Error('Expected the side draft’s explicit reasoning effort');
  const photos = request.images ?? [];
  if (photos.length && (request.model !== sideChatModel.model || request.effort !== 'low' || !request.localTools
    || photos.some(url => !url.startsWith('data:image/png;base64,')))) throw new Error('Invalid image request');
  record.name ||= request.text || '图片与项目文件';
  const id = 'turn-' + record.turns.length;
  const turn: Turn = { id, status: 'inProgress', items: [{ id: id + '-question', type: 'userMessage',
    content: [{ type: 'text', text: request.text }, ...photos.map(url => ({ type: 'image', url }))] }] };
  record.turns.push(turn);
  if (photos.length) {
    turn.items.push({ id: id + '-tool', type: 'commandExecution', status: 'completed' });
  }
  publish(request, 'turn/started', turn);
  if (request.text === activityQuestion || request.text === runningQuestion) {
    const running = request.text === runningQuestion;
    for (const item of activityItems(request.sideId, id, running)) {
      turn.items.push(item);
      const method = item.status === 'inProgress' ? 'item/started' : 'item/completed';
      const sideChat = { method, params: { threadId: request.sideId, turnId: id, item } };
      for (const listener of listeners) listener({ method: 'thread/sideChat', params: { threadId, sideChat } });
    }
    if (!running) {
      turn.status = 'completed';
      publish(request, 'turn/completed', { ...turn, items: [] });
    }
    return { turn };
  }
  if (request.text === approvalQuestion) {
    if (request.access !== 'read-only') throw new Error('Expected the manual approval policy');
    record.approval = { id: 123, method: 'item/fileChange/requestApproval',
      params: { threadId: request.sideId, turnId: id, reason: '更新项目说明', grantRoot: 'F:/projects/remoteai' } };
    for (const listener of listeners) listener({ method: 'thread/sideChat',
      params: { threadId, sideChat: record.approval } });
    return { turn };
  }
  const text = photos.length ? '已收到图片，并查看了当前项目的文件列表。' : record.turns.length === 1
    ? '上面提到的 **工作树** 是同一个仓库的另一份工作目录。你可以在里面切换分支，原目录中的修改会保留。'
    : '可以。用 `git worktree list` 就能查看这些工作目录。';
  for (const listener of listeners) listener({ method: 'thread/sideChat', params: {
    threadId, sideChat: { method: 'item/agentMessage/delta', params: {
      threadId: request.sideId, turnId: id, itemId: id + '-answer', delta: '正在查看上下文…' } },
  } });
  if (request.text !== '先停一下') setTimeout(() => {
    if (turn.status !== 'inProgress') return;
    turn.status = 'completed';
    turn.items.push({ id: id + '-answer', type: 'agentMessage', text });
    publish(request, 'turn/completed', turn);
  }, 130);
  return { turn };
}

export const sideChatFixture: SideChatClient = {
  subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  request: async <T,>(request: SideChatRequest) => structuredClone(respond(request)) as T,
};
