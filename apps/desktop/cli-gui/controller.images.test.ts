// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { useChatDraft } from '../../../shared/remote-chat/client/useChatDraft';
import { DraftScopes } from '../../../shared/remote-chat/client/draftScopes';
import { sessionKey } from '../../../shared/cli-gui/threadLinks';
import { CliController } from '../../../shared/cli-gui/controller';
import type { CliRequest, CliSession, ExternalEngine } from '../../../shared/cli-gui/types';

const image = { id: 'image-1', name: 'sample.png', url: 'data:image/png;base64,aGVsbG8=' };
function setup(engine: ExternalEngine, fail = false) {
  const session: CliSession = { id: 'created', engine, title: '', cwd: '', model: 'model',
    status: 'idle', archived: false, updatedAt: '', permissions: [] };
  const calls: CliRequest[] = [];
  const controller = new CliController({ subscribe: () => () => {}, request: async <T>(request: CliRequest) => {
    calls.push(request);
    if (request.action === 'send' && fail) throw new Error('client.cliGui.connectionFailed');
    if (request.action === 'create') return session as T;
    if (request.action === 'status') return { status: 'ready' } as T;
    if (request.action === 'list') return [] as T;
    if (request.action === 'read') return { session, entries: [], hasOlder: false } as T;
    if (request.action === 'catalog') return { status: 'ready', models: [{ id: 'model', label: 'Model' }], modes: [] } as T;
    return {} as T;
  } });
  const scopes = new DraftScopes();
  const root = createRoot(document.createElement('div'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let result!: ReturnType<typeof useChatDraft>;
  function Composer() {
    const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
    const scope = state.origin ? scopes.thread(sessionKey(state.origin)) : scopes.project(state.cwd);
    result = useChatDraft({ threadId: scope, disabled: false, sending: state.busy,
      selection: { model: state.model, effort: state.effort, access: 'read-only' },
      send: input => controller.submit(input, { create: vi.fn(), send: vi.fn(),
        claimDraft: id => scopes.created(scope, id) }) });
    return null;
  }
  act(() => root.render(createElement(Composer)));
  unmount = () => act(() => root.unmount());
  return { controller, calls, session, draft: () => result };
}
let unmount: () => void;
afterEach(() => { unmount(); vi.unstubAllGlobals(); });

it.each(['claude', 'gemini'] as const)('%s accepts image-only sends and clears accepted attachments', async engine => {
  const { controller, calls, draft } = setup(engine);
  await act(async () => {
    await controller.refresh(); controller.chooseEngine(engine); await controller.loadCatalog();
  });
  await act(async () => draft().addImages(async () => [image]));
  await act(async () => { expect(await draft().submit()).toBe(true); });
  expect(calls).toContainEqual(expect.objectContaining({ action: 'send', text: '', images: [image.url] }));
  expect(draft().images).toHaveLength(0);
});
it.each(['claude', 'gemini'] as const)('%s appends an annotation to its current draft', async engine => {
  const { controller, draft } = setup(engine);
  await act(async () => {
    await controller.refresh(); controller.chooseEngine(engine); await controller.loadCatalog();
  });
  await act(async () => { draft().setText('Review this'); await draft().addImages(async () => [image]); });
  act(() => draft().addAnnotatedImage(image.url));
  expect(draft()).toMatchObject({ text: 'Review this', images: [image, { url: image.url }] });
  expect(() => draft().addAnnotatedImage('invalid')).toThrow();
  expect(draft().images).toHaveLength(2);
  act(() => controller.chooseEngine('codex'));
  expect(draft().images).toHaveLength(2);
  await act(async () => { controller.newConversation('another-project'); });
  expect(draft().images).toHaveLength(0);
  act(() => controller.newConversation());
  expect(draft().images).toHaveLength(2);
});
it('keeps a failed first send with its created session and the same draft when the engine changes', async () => {
  const { controller, session, draft } = setup('claude', true);
  await act(async () => {
    await controller.refresh(); controller.chooseEngine('claude'); await controller.loadCatalog();
  });
  await act(async () => { draft().setText('retry'); await draft().addImages(async () => [image]); });
  await act(async () => { expect(await draft().submit()).toBe(false); });
  expect(draft()).toMatchObject({ text: 'retry', images: [image] });
  await act(async () => { controller.newConversation(); });
  expect(draft()).toMatchObject({ text: '', images: [] });
  await act(async () => { controller.chooseEngine('gemini'); });
  expect(draft().images).toHaveLength(0);
  await act(async () => { controller.open(session); await controller.refresh(); });
  expect(draft()).toMatchObject({ text: 'retry', images: [image] });
  await vi.waitFor(() => expect(controller.getSnapshot().catalog?.status).toBe('ready'));
});
