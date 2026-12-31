// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  DiscoveryAgentProvider, useAgentDocument, useAgentWindow, useDocumentFrame, usePresentationAssistant,
  type AgentDocument, type AgentWindow,
} from '../../../../../shared/chat/discovery/agentContext';

interface Location { owner?: string; host?: string; id?: string; page?: string; title?: string }

let root: ReturnType<typeof createRoot>;
let panel: AgentWindow;
let assistant: ReturnType<typeof usePresentationAssistant>;
const attach = vi.fn<AgentDocument['attach']>();
const create = vi.fn();
const mounts: string[] = [];

function Editor({ host = 'pc', id, page = 'notes', title }: Location) {
  const kind = page === 'presentations' ? 'presentations' : 'notes';
  useAgentDocument({ kind, active: page === kind, selected: id, title: kind, loaded: true,
    busy: false, select: 'Choose a note', createLabel: 'Create', tree: { create } }, title, attach);
  const windowState = useAgentWindow(host);
  const header = usePresentationAssistant();
  useLayoutEffect(() => {
    panel = windowState;
    assistant = header;
    if (panel.last) mounts.push(host + '/' + panel.last.session.key);
  });
  return null;
}

async function render({ owner = 'a', page = 'notes', ...options }: Location) {
  await act(async () => root.render(<DiscoveryAgentProvider page={page} owner={owner} report={vi.fn()}>
    <Editor page={page} {...options} />
  </DiscoveryAgentProvider>));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  mounts.length = 0;
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('moves only the open presentation launcher into the header and reuses its conversation', async () => {
  const page = 'presentations';
  await render({ page });
  expect(panel.floating).toBe(true);
  expect(assistant).toBeUndefined();
  await render({ page, id: 'one' });
  expect(panel.floating).toBe(false);
  expect(assistant?.open).toBe(false);
  act(() => assistant!.toggle());
  expect(panel.visible).toBe(true);
  expect(assistant?.open).toBe(true);
  const session = panel.last!.session;
  act(() => assistant!.toggle());
  expect(panel.visible).toBe(false);
  expect(panel.floating).toBe(false);
  act(() => assistant!.toggle());
  expect(panel.last?.session).toBe(session);
  act(panel.hide);
  await render({ page });
  expect(panel.floating).toBe(true);
  expect(assistant).toBeUndefined();
  await render({ page: 'notes', id: 'one' });
  expect(panel.floating).toBe(true);
  expect(assistant).toBeUndefined();
  expect(attach).not.toHaveBeenCalled();
});

it('separates launcher positions by account, library and editor and restores them after chat closes', async () => {
  await render({});
  const list = { x: 0, y: 1 };
  panel.launcher!.save(list);
  await render({ id: 'one' });
  expect(panel.launcher?.saved).toBeUndefined();
  const editor = { x: 0.4, y: 0.5 };
  panel.launcher!.save(editor);
  act(panel.show);
  expect(panel.launcher).toBeUndefined();
  act(panel.hide);
  expect(panel.launcher?.saved).toEqual(editor);
  await render({ id: 'two' });
  expect(panel.launcher?.saved).toEqual(editor);
  await render({ page: 'presentations' });
  expect(panel.launcher?.saved).toBeUndefined();
  await render({});
  expect(panel.launcher?.saved).toEqual(list);
  const previousKey = panel.launcher!.key;
  await render({ owner: 'b' });
  expect(panel.launcher?.saved).toBeUndefined();
  expect(panel.launcher?.key).not.toBe(previousKey);
});

it('remembers separate layouts for each editor and restores them after a temporary keyboard resize', async () => {
  let state: ReturnType<typeof useDocumentFrame>;
  function Frame({ module, height = 852 }: { module: AgentDocument['module']; height?: number }) {
    const layout = useDocumentFrame({ width: 393, height }, { module, id: 'current' });
    useLayoutEffect(() => { state = layout; });
    return null;
  }
  await act(async () => root.render(<Frame module="notes" />));
  const moved = { width: 329, height: 478, left: 28, top: 154 };
  act(() => state.save(moved));
  await act(async () => root.render(<Frame module="mind-map" />));
  expect(state!.frame.top).toBeGreaterThan(350);
  act(() => state.save({ ...moved, left: 38 }));
  await act(async () => root.render(<Frame module="notes" height={380} />));
  expect(state!.frame.height).toBeLessThan(380);
  await act(async () => root.render(<Frame module="notes" />));
  expect(state!.frame).toEqual(moved);
  await act(async () => root.render(<Frame module="mind-map" />));
  expect(state!.frame).toEqual({ ...moved, left: 38 });
});

it('follows selection, leaves the editor usable and creates no document reference until a send', async () => {
  await render({});
  act(panel.show);
  expect(panel.open).toBe(true);
  expect(panel.last).toBeUndefined();
  panel.target?.create();
  expect(create).toHaveBeenCalledOnce();
  await render({ id: 'a', title: 'Plan' });
  expect(panel.visible).toBe(true);
  const first = panel.last!.session;
  first.threadId = 'first';
  await render({ id: 'a', title: 'Updated' });
  expect(panel.last?.target.name).toBe('Updated');
  expect(panel.last?.session).toBe(first);
  await render({ id: 'b', title: 'Updated' });
  expect(panel.last?.session.drafts).not.toBe(first.drafts);
  expect(panel.last?.session.threadId).toBeUndefined();
  await render({ id: 'a', title: 'Updated' });
  expect(panel.last?.session).toBe(first);
  expect(attach).not.toHaveBeenCalled();
});

it('retains the conversation only across a browser preview and respects a manual close', async () => {
  await render({ id: 'a' });
  act(panel.show);
  const conversation = panel.last!.session;
  await render({ page: 'browser' });
  expect(panel.visible).toBe(false);
  expect(panel.last?.session).toBe(conversation);
  await render({ id: 'a' });
  expect(panel.visible).toBe(true);
  act(panel.hide);
  await render({ page: 'browser' });
  await render({ id: 'a' });
  expect(panel.open).toBe(false);
  act(panel.show);
  expect(panel.last?.session).toBe(conversation);
  await render({ page: 'discover' });
  expect(panel.last).toBeUndefined();
  await render({ id: 'a' });
  expect(panel.open).toBe(false);
});

it('never mounts a previous conversation on a different host or account, even during a layout transition', async () => {
  await render({ id: 'a' });
  act(panel.show);
  const first = panel.last!.session;
  mounts.length = 0;
  await render({ id: 'a', host: 'other' });
  expect(mounts).toEqual([]);
  expect(panel.open).toBe(false);
  act(panel.show);
  expect(panel.last?.session).not.toBe(first);
  mounts.length = 0;
  await render({ id: 'a', owner: 'b', host: 'other' });
  expect(mounts).toEqual([]);
  act(panel.show);
  await render({ id: 'a', owner: 'a' });
  act(panel.show);
  expect(panel.last?.session).not.toBe(first);
});
