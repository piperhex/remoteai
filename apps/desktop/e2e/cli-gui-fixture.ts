import type { CliCatalog, CliChange, CliHistory, CliRequest, CliSession, CliTransport } from '../../../shared/cli-gui/types';
import type { GuiAccountsClient, SelectableGuiAccount } from '../../../shared/remote-chat/guiAccounts';
import type { Thread, Model } from '../../../shared/conversation/types';
import type { GitStatus } from '../../../shared/remote-chat/gitWorkspace';
import type { InstallationProgress } from '../../../shared/cli/installProgressTypes';
import type { ThreadLink } from '../../../shared/cli-gui/types';

export const cliGitStatus = (cwd: string): GitStatus => ({ cwd, branch: 'main',
  branches: [{ name: 'main', occupied: false }], changedFiles: 0, isWorktree: false });

export const sidebarCodexThread: Thread = { id: 'codex-history', name: '评审界面改动', preview: '评审界面改动',
  cwd: 'F:/projects/remoteai', updatedAt: Date.parse('2026-11-10T08:00:30Z') / 1000,
  status: { type: 'idle' }, turns: [] };

export function createCliGuiFixture(ready = true, options: { manualInstall?: boolean } = {}) {
  let rejectSend = false;
  const failSendOnce = () => { rejectSend = true; };
  const installed = new Set(ready ? ['claude', 'gemini'] : []);
  const installing = new Set<string>();
  const progress = new Map<string, InstallationProgress>();
  let account: SelectableGuiAccount = { kind: 'account', id: 'internal' };
  const accountListeners = new Set<() => void>();
  const accounts: GuiAccountsClient = {
    read: async () => ({ selection: account, running: true, choices: [
      { kind: 'account', id: 'internal', name: 'Remote AI', detail: 'Pro', available: true },
      { kind: 'provider', id: 'provider', name: 'Team API', detail: 'Third-party models', available: true },
    ] }),
    select: async value => { account = value; accountListeners.forEach(listener => listener()); return value; },
    subscribe: listener => { accountListeners.add(listener); return () => { accountListeners.delete(listener); }; },
  };
  const sessions: CliSession[] = (['claude', 'gemini'] as const).map(engine => ({
    id: `${engine}-history`, engine, title: engine === 'claude' ? '检查项目结构' : '整理测试计划',
    cwd: 'F:/projects/remoteai', model: 'gpt-6', effort: 'high',
    updatedAt: '2026-11-10T08:00:00Z', status: 'idle', archived: false, permissions: [],
  }));
  const entries = new Map<string, CliHistory['entries']>();
  const olderPages = new Map<string, CliHistory['entries']>();
  for (const session of sessions) entries.set(session.id, [
    { id: '1', first: 1, last: 1, role: 'user', text: session.title },
    { id: '2', first: 2, last: 2, role: 'assistant', text: '已读取项目说明。接下来会检查共享组件和现有测试。' },
  ]);
  const calls: CliRequest[] = [];
  let links: ThreadLink[] = [];
  const codexThreads = [structuredClone(sidebarCodexThread)];
  const codexPrompts: string[] = [];
  const codexModes: (boolean | undefined)[] = [];
  const goals = new Map<string, string>();
  const codex = (input: { operation?: string; threadId?: string; cwd?: string; text?: string; planMode?: boolean;
    objective?: string }) => {
    if (input.operation === 'start') {
      const thread = { ...sidebarCodexThread, id: 'codex-' + codexThreads.length,
        name: 'Codex', turns: [], cwd: input.cwd ?? '' };
      codexThreads.push(thread);
      // A later send must not mutate the client's copy before it synchronizes history.
      return { thread: structuredClone(thread) };
    }
    const thread = codexThreads.find(entry => entry.id === input.threadId) ?? codexThreads[0];
    if (input.operation === 'goalClear') { goals.delete(thread.id); return {}; }
    if (input.operation === 'goalGet' || input.operation === 'goalSet') {
      if (input.operation === 'goalSet' && input.objective) goals.set(thread.id, input.objective);
      const objective = goals.get(thread.id);
      return { goal: objective ? { threadId: thread.id, objective, status: 'active', tokenBudget: null,
        tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1 } : null };
    }
    if (input.operation !== 'send') return { thread: structuredClone(thread) };
    const id = 'codex-turn-' + codexPrompts.length;
    codexPrompts.push(input.text!);
    codexModes.push(input.planMode);
    const turn = { id, status: 'completed', items: [
      { id: 'user-' + id, type: 'userMessage', content: [
        { type: 'text', text: input.text!.split('<codex_gui_conversation_context>')[0].trimEnd() },
      ] },
      { id: 'reply-' + id, type: 'agentMessage', text: 'Codex 已完成检查。' },
    ] };
    thread.turns!.push(turn);
    return { turn };
  };
  const queues = new Map<string, Extract<CliRequest, { action: 'send' }>[]>();
  const images = new Map<string, string>();
  let catalogOverride: ((input: Extract<CliRequest, { action: 'catalog' }>) => Promise<CliCatalog>) | undefined;
  const setCatalog = (catalog: NonNullable<typeof catalogOverride>, model: (session: CliSession) => string) => {
    catalogOverride = catalog;
    for (const session of sessions) { session.model = model(session); session.effort = undefined; }
  };
  const listeners = new Set<(change?: CliChange) => void>();
  const notify = (change?: CliChange) => listeners.forEach(listener => listener(change));
  const setInstallProgress = (engine: string, value: InstallationProgress) => {
    installing.add(engine); progress.set(engine, value); notify({ runtime: true });
  };
  const finishInstall = (engine: string) => {
    installing.delete(engine); progress.delete(engine); installed.add(engine); notify({ runtime: true });
  };
  const request = async (input: CliRequest): Promise<unknown> => {
    calls.push(input);
    if (input.action === 'threadLinks') return links;
    if (input.action === 'switchThread') {
      const ordinal = entries.get(input.source.id)?.filter(item => item.role === 'user').length;
      const { source, target } = input;
      const before = links.find(link => link.sessions[source.engine] === source.id);
      if (input.revision !== (before?.segments.length ?? 0)) throw new Error('client.cliGui.busy');
      const next: ThreadLink = {
        sessions: { ...before?.sessions, [source.engine]: source.id, [target.engine]: target.id },
        segments: [...before?.segments.slice(0, -1) ?? [],
          { engine: source.engine, through: input.codexTurnId ?? ordinal ?? '' }, { engine: target.engine }],
      };
      links = [...links.filter(link => link !== before), next];
      return next;
    }
    if (input.action === 'status') return { threadSwitchV1: true, fileAttachmentsV1: true,
      conversationReferencesV1: true, queueV1: true,
      ...(input.engine === 'claude' && { editLastMessageV1: true, sessionModeV1: true }),
      status: installing.has(input.engine) ? 'installing'
      : installed.has(input.engine) ? 'ready' : 'missing', version: '0.15.4', progress: progress.get(input.engine),
      cliVersion: installed.has(input.engine) ? input.engine === 'claude' ? '2.1.42' : '0.32.1' : undefined };
    if (input.action === 'install') {
      setInstallProgress(input.engine, { phase: 'preparing', downloaded: 0 });
      if (!options.manualInstall) setTimeout(() => finishInstall(input.engine), 1500);
      return {};
    }
    if (input.action === 'catalog' && catalogOverride) return catalogOverride(input);
    if (input.action === 'catalog') return { status: 'ready',
      currentMode: sessions.find(item => item.id === input.id)?.currentMode,
      models: [{ id: account.kind === 'account' ? 'gpt-6' : 'team-model',
        label: account.kind === 'account' ? 'GPT-6' : 'Team Model', isDefault: true, defaultEffort: 'high',
        efforts: [{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] }],
      modes: input.engine === 'claude' ? [
        { id: 'plan', label: 'Plan Mode' }, { id: 'default', label: 'Always Ask' },
        { id: 'acceptEdits', label: 'Accept File Edits' }, { id: 'auto', label: 'Auto mode' },
        { id: 'bypassPermissions', label: 'Bypass' },
      ] : [{ id: 'default', label: 'Default' }, { id: 'autoEdit', label: 'Auto Edit' },
        { id: 'yolo', label: 'YOLO' }, { id: 'plan', label: 'Plan' }], defaultMode: 'default' };
    if (input.action === 'list') return sessions.filter(item => item.engine === input.engine
      && item.archived === input.archived);
    if (input.action === 'create') {
      const session: CliSession = { id: `created-${sessions.length}`, engine: input.engine, title: '新的项目任务',
        cwd: input.cwd, model: input.model, backing: input.backing, currentMode: input.mode,
        updatedAt: new Date().toISOString(), status: 'idle',
        archived: false, permissions: [] };
      sessions.push(session); entries.set(session.id, []); return session;
    }
    if (!('id' in input)) return {};
    const session = sessions.find(item => item.id === input.id && item.engine === input.engine);
    if (!session) throw new Error('client.cliGui.invalidRequest');
    if (input.action === 'image') return images.get(`${session.id}:${input.source}`);
    const pending = queues.get(session.id) ?? [];
    if (input.action === 'queue') {
      const index = pending.findIndex(item => item.messageId === input.messageId);
      if (index < 0) throw new Error('client.cliGui.invalidRequest');
      const item = pending.splice(index, 1)[0];
      if (input.command === 'queueMoveUp' || input.command === 'queueMoveDown') {
        pending.splice(index + (input.command === 'queueMoveUp' ? -1 : 1), 0, item);
      }
      notify();
      return input.command === 'queueTake' ? { draft: { text: item.text, images: item.images ?? [],
        attachments: item.attachments, skills: [] } } : {};
    }
    if (input.action === 'read') return { session: structuredClone(session),
      queue: pending.map(item => ({ id: item.messageId, text: item.text, busy: false,
        imageCount: item.images?.length ?? 0, attachmentCount: item.attachments?.length ?? 0 })), entries: input.cursor
      ? olderPages.get(session.id) ?? [{ id: '0', first: 0, last: 0, role: 'assistant', text: '更早的项目讨论已恢复。' }]
      : entries.get(session.id), cursor: { epoch: 'test', seq: input.cursor ? 0 : 1 }, hasOlder: !input.cursor };
    if (input.action === 'setMode') {
      session.currentMode = input.mode;
      notify();
      return { currentMode: session.currentMode };
    }
    if (input.action === 'send' || input.action === 'editMessage') {
      if (rejectSend) { rejectSend = false; throw new Error('client.cliGui.connectionFailed'); }
      if (input.action === 'send' && input.enqueue) {
        queues.set(session.id, [...pending, input]); notify(); return {};
      }
      const sources = input.images?.map((url, index) => {
        const source = `chat-image://${(input.engine === 'claude' ? 'a' : 'b').repeat(63)}${index}`;
        images.set(`${session.id}:${source}`, url); return source;
      });
      const list = entries.get(session.id)!;
      if (input.action === 'editMessage') {
        const last = list.filter(item => item.role === 'user').at(-1);
        if (!last || last.messageId !== input.targetMessageId) throw new Error('client.cliGui.busy');
        list.splice(list.indexOf(last));
      }
      const first = (list.at(-1)?.last ?? 2) + 1;
      const ordinal = list.filter(entry => entry.role === 'user').length + 1;
      list.push({ id: String(first), first, last: first, role: 'user', text: input.text,
        messageId: input.messageId, images: sources, attachments: input.attachments, ordinal },
        { id: String(first + 1), first: first + 1, last: first + 1, ordinal,
          role: 'assistant', text: '已经检查现有代码。需要确认后才能更新项目文件。' });
      const prompt = session.cwd.startsWith('remoteai-project://')
        ? { title: 'mcp__remoteai_project__project_edit', description: 'README.md\n- npm start\n+ npm run dev' }
        : { title: '更新项目说明', description: 'README.md · 补充本地开发步骤' };
      const geminiProject = input.engine === 'gemini' && session.cwd.startsWith('remoteai-project://');
      session.permissions = [{ id: 'permission-1', ...prompt, actions: [
        { id: geminiProject ? 'proceed_once' : 'once:exact', label: '', behavior: 'allow' },
        { id: geminiProject ? 'cancel' : 'deny:exact', label: '', behavior: 'deny' },
      ] }];
    }
    if (input.action === 'approve') {
      const permission = session.permissions.find(item => item.id === input.permissionId);
      const chosen = permission?.actions.find(action => action.id === input.actionId);
      if (session.cwd.startsWith('remoteai-project://') && chosen?.behavior === 'allow') {
        const list = entries.get(session.id)!;
        const first = (list.at(-1)?.last ?? 0) + 1;
        list.push({ id: String(first), first, last: first, role: 'tool', status: 'completed', text: '',
          changes: [{ path: 'README.md', kind: { type: 'update' }, diff: '@@ @@\n-npm start\n+npm run dev' }] },
        { id: String(first + 1), first: first + 1, last: first + 1, role: 'assistant', text: '已更新 README.md。' });
      }
      session.permissions = [];
    }
    if (input.action === 'archive') session.archived = true;
    notify(); return { ok: true };
  };
  const transport: CliTransport = { request: async <T>(input: CliRequest) => await request(input) as T,
    subscribeAccountChange: accounts.subscribe,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
  const models = (): Model[] => [{ id: account.kind === 'account' ? 'gpt-6' : 'team-model',
    model: account.kind === 'account' ? 'gpt-6' : 'team-model',
    displayName: account.kind === 'account' ? 'GPT-6' : 'Team Model', isDefault: true,
    defaultReasoningEffort: 'high', supportedReasoningEfforts: [
      { reasoningEffort: 'medium', description: 'Medium' }, { reasoningEffort: 'high', description: 'High' },
    ] }];
  const setHistory = (engine: 'claude' | 'gemini', items: CliHistory['entries'], status: string,
    older?: CliHistory['entries']) => {
    const session = sessions.find(value => value.id === `${engine}-history`)!;
    if (older) olderPages.set(session.id, older);
    session.status = status; entries.set(session.id, items); notify({ engine, id: session.id, history: true });
  };
  return { transport, calls, accounts, models, failSendOnce, setInstallProgress, finishInstall, setHistory, setCatalog,
    codex, codexThreads, codexPrompts, codexModes };
}
