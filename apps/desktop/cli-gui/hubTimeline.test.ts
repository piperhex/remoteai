import { expect, it } from 'vitest';
import { handoffContext } from '../../../shared/cli-gui/handoff';
import { visibleUserContent } from '../../../shared/chat/conversationContext';
import { conversationThread, timelineTurns } from '../../../shared/cli-gui/threadTimeline';
import type { CliHistory, CliSession, ThreadLink } from '../../../shared/cli-gui/types';
import { linkedRunningConversations } from '../../../shared/conversation/runningConversationEntries';
import { linkedDirectory } from '../../../shared/cli-gui/linkedDirectory';
import { hubServiceIds, hubSpeedThreadId } from '../../../shared/cli-gui/hubSession';
import { CliController } from '../../../shared/cli-gui/controller';
import { cliSettingsFields } from '../../../shared/cli-gui/settingsFields';
import { DEFAULT_COMPOSER } from '../../../shared/remote-chat/composer';
import { emptySidebar, threadPresentation } from '../../../shared/remote-chat/sidebar';
import type { Thread, Turn } from '../../../shared/conversation/types';
import { timelineEntry } from './mapping';

const session = (engine: CliSession['engine']): CliSession => ({
  id: engine + '-id', engine, title: engine + ' title', cwd: '/work', model: 'm',
  updatedAt: '2026-11-15', archived: false, status: 'idle', permissions: [],
});
const link: ThreadLink = {
  sessions: { codex: 'original', claude: 'claude-id', gemini: 'gemini-id' },
  segments: [{ engine: 'codex', through: 'A' }, { engine: 'claude', through: 1 }, { engine: 'gemini', through: 1 },
    { engine: 'codex', through: 'B' }, { engine: 'gemini', through: 2 }, { engine: 'claude' }],
};
const user = (id: string, text: string): Turn => ({ id, status: 'completed',
  items: [{ id, type: 'userMessage', content: [{ type: 'text', text }] }] });
const codex: Thread = { id: 'original', name: 'Original title', preview: '', cwd: '/work', updatedAt: 3,
  turns: [user('A', 'A'), user('B', 'B')] };
const page = (engine: CliSession['engine']): CliHistory => ({
  session: session(engine), hasOlder: true, cursor: { epoch: 'reload', seq: 9 },
  entries: [1, 2].map(ordinal => ({ id: String(ordinal * 9), first: ordinal * 9, last: ordinal * 9, ordinal,
    role: 'user', text: engine + '-' + ordinal })),
});
const source = { link, codex, history: page('claude'), companion: page('gemini') };
const decode = (value: string) => JSON.parse(value.slice(value.indexOf('>') + 1, value.lastIndexOf('<')));

it('keeps native Codex IDs and scopes colliding CLI IDs while sorting replayed users by ordinal', () => {
  expect(conversationThread({ codex })).toBe(codex);
  const merged = conversationThread(source)!;
  expect(merged.id).toBe('original');
  expect(merged.turns!.map(turn => turn.id)).toEqual(['A', 'claude:9', 'gemini:9', 'B', 'gemini:18', 'claude:18']);
  expect(merged.turns![0]).toBe(codex.turns![0]);
  expect(new Set(merged.turns!.map(turn => turn.items[0].id)).size).toBe(6);
  expect(source.history.entries[0].id).toBe('9');
  expect(timelineTurns({ ...source, codex: { ...codex, turns: [codex.turns![1]] } })
    .map(row => row.turn.id)).toEqual(['claude:9', 'gemini:9', 'B', 'gemini:18', 'claude:18']);
  expect(handoffContext(timelineTurns(source), 'claude')).toBeUndefined();
  expect(decode(handoffContext(timelineTurns(source), 'codex')!).messages).toEqual([
    { role: 'user', text: 'gemini-2' }, { role: 'user', text: 'claude-2' },
  ]);
});

it('keeps an external origin through an empty switch and defers tool reads using native IDs', () => {
  const history = page('claude');
  history.entries.push({ id: '20', first: 20, last: 20, ordinal: 2, role: 'tool', title: 'check',
    text: 'preview', detailCursor: { epoch: 'reload', seq: 21 } });
  const thread = conversationThread({ history, codex, link: { sessions: { claude: 'claude-id', codex: 'original' },
    segments: [{ engine: 'claude', through: 1 }, { engine: 'codex', through: 'A' }, { engine: 'claude', through: 1 },
      { engine: 'codex', through: 'B' }, { engine: 'claude' }] } })!;
  expect(thread.id).toBe('cli:claude:claude-id');
  expect(thread.turns!.map(turn => turn.id)).toEqual(['claude:9', 'A', 'B', 'claude:18']);
  expect(thread.turns!.at(-1)!.items.at(-1)).toMatchObject({ id: 'cli:claude:claude-id:20',
    detailsRef: { threadId: 'claude-id', turnId: '18', itemId: '20' } });
});

it('routes context, project files and metrics independently from the conversation draft key', () => {
  const controller = new CliController({ subscribe: () => () => {}, request: async () => { throw new Error(); } });
  const origin = { ...session('claude'), metricsSessionId: 'claude-route' };
  const other = { ...session('gemini'), metricsSessionId: 'gemini-route' };
  const key = 'cli:claude:claude-id';
  const ids = () => hubServiceIds(controller.getSnapshot(), key);
  const speed = () => hubSpeedThreadId(controller.getSnapshot(), key);
  expect(hubSpeedThreadId(undefined, null)).toBeNull();
  expect(hubSpeedThreadId(undefined, 'standalone')).toBe('standalone');
  expect(hubServiceIds(undefined, 'standalone')).toEqual({
    codexId: 'standalone', contextId: 'standalone', metricsId: 'standalone',
  });
  controller.patch({ origin, selected: origin, links: [], engine: 'codex' });
  expect(speed()).toBeUndefined();
  expect(ids()).toEqual({ codexId: null, contextId: null, metricsId: null });
  controller.patch({ links: [{ sessions: link.sessions, segments: [{ engine: 'claude', through: 1 },
    { engine: 'gemini', through: 1 }, { engine: 'codex' }] }], sessions: [other] });
  expect(ids()).toEqual({ codexId: 'original', contextId: 'original', metricsId: 'original' });
  expect(speed()).toBe('original');
  controller.patch({ engine: 'gemini' });
  expect(ids()).toEqual({ codexId: 'original', contextId: null, metricsId: 'gemini-route' });
  expect(speed()).toBe('gemini-route');
  controller.patch({ engine: 'claude' });
  expect(ids()).toEqual({ codexId: 'original', contextId: null, metricsId: 'claude-route' });
  expect(speed()).toBe('claude-route');
  controller.patch({ selected: session('claude'), origin: session('claude'), links: [] });
  expect(speed()).toBeUndefined();
});

it('offers the same three mobile speed choices only for a proxy-backed agent or its new draft', () => {
  const controller = new CliController({ subscribe: () => () => {}, request: async () => { throw new Error(); } });
  const catalog = { status: 'ready' as const, models: [], modes: [], usesGuiModels: true };
  controller.patch({ engine: 'claude', catalog });
  expect(hubSpeedThreadId(controller.getSnapshot(), null)).toBeNull();
  const fields = cliSettingsFields(controller.getSnapshot(), true, { ...DEFAULT_COMPOSER, speed: 'fast' });
  expect(fields.map(item => item.field)).toEqual(['model', 'effort', 'speed', 'access']);
  expect(fields[2].value).toBe('fast');
  expect(fields[2].options.map(option => option.value)).toEqual(['normal', 'fast', 'ultrafast']);
  controller.patch({ catalog: { ...catalog, usesGuiModels: false } });
  expect(hubSpeedThreadId(controller.getSnapshot(), null)).toBeUndefined();
  expect(cliSettingsFields(controller.getSnapshot(), true, DEFAULT_COMPOSER).map(item => item.field))
    .toEqual(['model', 'effort', 'access']);
});

it('passes only public replies, applied paths and plans and never recursively replays hidden payloads', () => {
  const marker = '<codex_gui_conversation_context>{"private":"secret"}</codex_gui_conversation_context>';
  const turn = user('q', 'last question' + marker);
  turn.items.push(
    { id: 'reasoning', type: 'reasoning', summary: ['secret'] },
    { id: 'tool', type: 'commandExecution', aggregatedOutput: 'secret' },
    { id: 'answer', type: 'agentMessage', text: 'answer' + marker },
    { id: 'denied', type: 'fileChange', status: 'declined',
      changes: [{ path: 'secret', diff: '', kind: { type: 'add' } }] },
    { id: 'done', type: 'fileChange', status: 'completed',
      changes: [{ path: 'result.ts', diff: 'secret', kind: { type: 'edit' } }] },
  );
  turn.plan = [{ status: 'inProgress', step: 'verify' }];
  const data = handoffContext([{ engine: 'codex', turn }], 'gemini')!;
  expect(data).not.toContain('secret');
  expect(decode(data).messages).toEqual([{ role: 'user', text: 'last question' }, { role: 'assistant', text: 'answer' },
    { role: 'files', text: 'result.ts' }, { role: 'plan', text: '[inProgress] verify' }]);
  expect(visibleUserContent(['next\n' + data])).toEqual([{ type: 'text', text: 'next' }]);
});

it('bounds serialized history including escaping, preserves the latest request and keeps Unicode intact', () => {
  const history = Array.from({ length: 58 }, (_, n) => ({ engine: 'codex' as const,
    turn: user(String(n), '🦊"<&'.repeat(3400) + ' end ' + n) }));
  const data = handoffContext(history, 'gemini')!;
  expect(data.length).toBeLessThanOrEqual(30_000);
  expect(data.match(/</g)).toHaveLength(2);
  expect(decode(data).truncated).toBe(true);
  expect(decode(data).messages.at(-1).text).toContain('end 57');
  for (const message of decode(data).messages) expect(message.text).not.toMatch(/[\uD800-\uDFFF]/u);
  expect(decode(handoffContext(history.map((row, n) => ({ ...row, turn: user('q', String(n)) })), 'claude')!)
    .messages).toHaveLength(48);
});

it('uses Codex command, plan and error presentation without handing off process output or provider errors', () => {
  const history = page('gemini');
  history.entries.push(
    timelineEntry({ type: 'tool_call', name: 'Bash', callId: 'run', status: 'completed', error: null,
      detail: { type: 'shell', cwd: '/work', exitCode: 0, command: 'pwd', output: 'private' } }, 19, 19),
    timelineEntry({ type: 'tool_call', name: 'plan', callId: 'plan', status: 'completed', error: null,
      detail: { type: 'plan', text: 'Test changes' } }, 20, 20),
    { id: '21', first: 21, last: 21, role: 'notice', text: 'private notice' },
    { id: '22', first: 22, last: 22, role: 'error', text: 'private error' },
  );
  const turn = conversationThread({ history })!.turns!.at(-1)!;
  expect(turn.items[1]).toMatchObject({ type: 'commandExecution', command: 'pwd',
    aggregatedOutput: 'private', exitCode: 0 });
  expect(turn.items[2]).toMatchObject({ type: 'plan', text: 'Test changes' });
  expect(turn).toMatchObject({ status: 'failed', error: { message: 'private error' } });
  const context = handoffContext(timelineTurns({ history }), 'codex')!;
  expect(context).not.toContain('private');
  expect(context).toContain('Test changes');
});

it('merges running and approval state into the original entry while keeping the provider permission private', () => {
  const live = { ...session('claude'), metricsSessionId: 'speed',
    permissions: [{ id: 'pending', title: 'Review', actions: [] }] };
  const sessions = [live, session('gemini')];
  const directory = linkedDirectory([codex], sessions, [link]);
  expect(directory.sessions).toEqual([]);
  const sidebar = { ...emptySidebar(), threads: {
    original: { cwd: '/work', title: 'Original title', projectName: '', running: false } } };
  expect(threadPresentation(directory.threads[0], sidebar).running).toBe(true);
  expect(directory.threads[0].agentActivity?.needsInput).toBe(true);
  const controller = new CliController({ subscribe: () => () => {}, request: async () => { throw new Error(); } });
  controller.patch({ links: [link], sessions, selected: live });
  const result = linkedRunningConversations([], [codex], controller.getSnapshot());
  expect(result.items).toEqual([expect.objectContaining({ id: 'original', title: 'Original title',
    metricsId: 'speed', needsInput: true })]);
  const reversed = { ...link, segments: [{ engine: 'gemini' as const, through: 1 }, { engine: 'claude' as const }] };
  expect(linkedDirectory([], sessions, [reversed]).sessions).toEqual([expect.objectContaining({
    id: 'gemini-id', permissions: [], permissionCount: 1,
  })]);
});
