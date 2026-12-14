import { expect, it, vi } from 'vitest';
import type { CliHistory, CliRequest, CliSession, CliTransport } from '../../../shared/cli-gui/types';
import { CliController } from '../../../shared/cli-gui/controller';
import { switchBlocked } from '../../../shared/cli-gui/hubSession';
import { linkedDirectory } from '../../../shared/cli-gui/linkedDirectory';
import { HISTORY_ENTRY_LIMIT } from '../../../shared/chat/historyBudget';
import { createCliGuiFixture, sidebarCodexThread } from '../e2e/cli-gui-fixture';

const original = { ...sidebarCodexThread, turns: [{ id: 'seed', status: 'completed', items: [
  { id: 'message', type: 'userMessage', content: [{ type: 'text', text: 'Original question' }] },
] }] };
const host = { create: vi.fn(), send: vi.fn(), thread: original, selected: () => original.id };
const draft = { text: 'Continue', access: 'read-only' as const };

async function setup(intercept?: (request: CliRequest) => Promise<unknown> | undefined) {
  const fixture = createCliGuiFixture();
  const request: CliTransport['request'] = async <T,>(input: CliRequest) =>
    await (intercept?.(input) ?? fixture.transport.request(input)) as T;
  const controller = new CliController({ ...fixture.transport, request });
  await controller.refresh();
  controller.followCodex(original.id, original.cwd, false);
  controller.chooseEngine('claude');
  await vi.waitFor(() => expect(controller.getSnapshot().catalog?.status).toBe('ready'));
  return { controller, fixture };
}

it('discards a late creation after navigation and never exposes a backing session as a separate chat', async () => {
  let release!: (value: CliSession) => void;
  const pending = new Promise<CliSession>(resolve => { release = resolve; });
  const create = vi.fn(() => pending);
  const { controller, fixture } = await setup(request => request.action === 'create' ? create() : undefined);
  const send = controller.submit(draft, host);
  expect(create).toHaveBeenCalledOnce();
  controller.followCodex('another', '/elsewhere', false);
  const child: CliSession = { engine: 'claude', id: 'invisible', title: '', model: 'gpt-6', permissions: [],
    updatedAt: '2026-12-01', status: 'idle', cwd: original.cwd, archived: false, backing: true };
  release(child);
  expect(await send).toBe(false);
  expect(controller.getSnapshot().codexId).toBe('another');
  expect(fixture.calls.filter(call => call.action === 'send' || call.action === 'switchThread')).toHaveLength(0);
  expect(linkedDirectory([original], [child]).sessions).toEqual([]);
});

it('rejects a history page for a different session before it can enter the handoff', async () => {
  const originalCli: CliSession = { id: 'current', engine: 'claude', model: 'gpt-6', permissions: [], title: '',
    updatedAt: '2026-12-01', archived: false, status: 'idle', cwd: original.cwd };
  const { controller } = await setup(request => request.action === 'read' ? Promise.resolve({
    session: { ...originalCli, id: 'another' }, entries: [], hasOlder: false,
  }) : undefined);
  controller.open(originalCli);
  await vi.waitFor(() => expect(controller.getSnapshot().loading).toBe(false));
  expect(controller.getSnapshot().error).toBe('client.cliGui.historyFailed');
  expect(controller.getSnapshot().history).toBeNull();
  expect(controller.getSnapshot().origin?.id).toBe('current');
  controller.chooseEngine('codex');
  const create = vi.fn();
  expect(await controller.submit(draft, { create, send: vi.fn() })).toBe(false);
  expect(create).not.toHaveBeenCalled();
});

it('does not deliver when a handoff response names a different destination', async () => {
  const { controller, fixture } = await setup(request => request.action === 'switchThread' ? Promise.resolve({
    sessions: { codex: original.id, claude: 'not-the-created-session' },
    segments: [{ engine: 'codex', through: 'seed' }, { engine: 'claude' }],
  }) : undefined);
  expect(await controller.submit(draft, host)).toBe(false);
  expect(controller.getSnapshot().error).toBe('client.cliGui.historyFailed');
  expect(fixture.calls.some(call => call.action === 'send')).toBe(false);
  expect(fixture.calls.find(call => call.action === 'create')).toMatchObject({ backing: true });
});

it('forwards only the chosen reference and current model, preserving the separate handoff context', async () => {
  const { controller, fixture } = await setup();
  const attachments = [{ kind: 'conversation' as const, name: 'Selected plan', path: 'codex-thread://source' }];
  expect(await controller.submit({ ...draft, attachments }, host)).toBe(true);
  const sent = fixture.calls.filter(call => call.action === 'send');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ engine: 'claude', text: 'Continue', revision: 2, attachments,
    context: expect.stringContaining('Original question') });
  expect(controller.getSnapshot().history?.session.permissions).toHaveLength(1);
  expect(switchBlocked(controller.getSnapshot())).toBe(true);
  controller.chooseEngine('codex');
  expect(controller.getSnapshot().engine).toBe('claude');
});

it('leaves unsupported bindings and their drafts untouched before creating anything', async () => {
  const { controller, fixture } = await setup();
  expect(await controller.submit({ ...draft, attachments: [
    { kind: 'ssh', name: 'Production', path: 'ssh-profile://test' },
  ] }, host)).toBe(false);
  expect(controller.getSnapshot().error).toBe('client.cliGui.unsupportedContent');
  expect(fixture.calls.some(call => call.action === 'create' || call.action === 'switchThread')).toBe(false);
});

it('can leave the older reading window of a companion CLI without losing its live turn', async () => {
  const entries = Array.from({ length: HISTORY_ENTRY_LIMIT }, (_, index) => ({
    id: String(index), first: index, last: index, role: 'assistant' as const, text: 'Old reply ' + index,
  }));
  const session: CliSession = { engine: 'gemini', id: 'second', title: 'B', cwd: '', model: 'test', permissions: [],
    status: 'idle', updatedAt: '2026-12-01', archived: false };
  const older: CliHistory = { session, entries, cursor: { epoch: 'a', seq: 0 }, hasOlder: false };
  const { controller } = await setup(request => request.action === 'read' && request.cursor
    ? Promise.resolve(older) : undefined);
  const companion: CliHistory = { session, entries: [{ id: 'latest', first: 500, last: 500,
    role: 'assistant', text: 'Latest reply' }], cursor: { epoch: 'a', seq: 500 }, hasOlder: true };
  controller.patch({ companion });
  await controller.loadOlder(true);
  expect(controller.getSnapshot().olderView?.entries[0].text).toBe('Old reply 0');
  expect(switchBlocked(controller.getSnapshot())).toBe(true);
  controller.showLatest();
  expect(controller.getSnapshot().olderView).toBeUndefined();
  expect(controller.getSnapshot().companion).toBe(companion);
  expect(switchBlocked(controller.getSnapshot())).toBe(false);
});
