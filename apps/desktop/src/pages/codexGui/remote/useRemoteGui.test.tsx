// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRemoteGui } from './useRemoteGui';
import { pagedHistoryDelta } from '../../../../../../shared/remote-chat/testing/history';
import { basicChatHandshake } from '../../../../../../shared/remote-chat/testing/handshake';
import type { ConnectionEvents } from '../../../../../../shared/remote-chat/client/connection';
import type { Thread } from '../../../../../../shared/remote-chat/client/types';

const fixture = vi.hoisted(() => ({
  start: vi.fn(), stop: vi.fn(), request: vi.fn<(method: string) => Promise<unknown>>(),
}));
vi.mock('./desktopChatConnection', () => ({
  desktopChatConnection: (_identity: unknown, _deviceId: string, events: ConnectionEvents) => ({
    start: () => { fixture.start(); events.mode('relay'); events.ready(); },
    stop: fixture.stop,
    request: <T,>(method: string) => fixture.request(method) as Promise<T>,
  }),
}));
vi.mock('../../../api/sshProfiles', () => ({ createDesktopSshProfiles: () => undefined }));

const identity = { baseUrl: 'https://fixture.test', userId: 'owner' };
const thread: Thread = { id: 'chat', cwd: '/project', preview: '', updatedAt: 1, turns: [
  { id: 'turn', status: 'completed', items: [{ id: 'answer', type: 'agentMessage', text: 'Saved reply' }] },
] };
let root: Root;
let host: HTMLDivElement;
let chat: ReturnType<typeof useRemoteGui>;

function View({ active, selected }: { active: boolean; selected: boolean }) {
  chat = useRemoteGui(identity, 'computer', active, selected);
  return null;
}
const render = (active: boolean, selected = true) => act(async () => {
  root.render(<View active={active} selected={selected} />);
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers(); vi.clearAllMocks(); localStorage.clear();
  fixture.request.mockImplementation(async method => method === 'connect'
    ? basicChatHandshake : { data: [], nextCursor: null });
  host = document.createElement('div'); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it('retains history and previews across browser navigation while pausing hidden polling', async () => {
  await render(true);
  fixture.request.mockResolvedValue(pagedHistoryDelta(thread));
  await act(async () => { await chat.controller.select(thread); });
  const selected = chat.controller.snapshot().selected;
  const dispose = vi.fn();
  chat.controller.previewDownloads = { image: vi.fn(), text: vi.fn(), saveImage: vi.fn(), dispose };
  const refresh = vi.spyOn(chat.controller, 'refreshSelected');
  await render(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(chat.controller.snapshot().selected).toBe(selected);
  expect(dispose).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(fixture.start).toHaveBeenCalledOnce();
  expect(fixture.stop).not.toHaveBeenCalled();

  let finish!: (value: unknown) => void;
  fixture.request.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await render(true);
  expect(chat.state).toMatchObject({ selected, historyLoading: true });
  expect(chat.state.selected?.turns).toHaveLength(1);
  await act(async () => { finish(pagedHistoryDelta(thread)); });
  expect(chat.state.historyLoading).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(refresh).toHaveBeenCalledTimes(2);
  await act(async () => { finish(pagedHistoryDelta(thread)); });
});

it('uses the in-process connection when this computer runs the agent for a remote project', async () => {
  const stop = vi.fn();
  const localConnection = vi.fn((events: ConnectionEvents) => ({
    start() { events.mode('direct'); events.ready(); }, stop,
    request: <T,>(method: string) => fixture.request(method) as Promise<T>,
  }));
  function OnThisComputer() {
    chat = useRemoteGui(identity, 'this', true, { localConnection });
    return null;
  }
  await act(async () => root.render(<OnThisComputer />));
  expect(localConnection).toHaveBeenCalledOnce();
  expect(chat.state.mode).toBe('direct');
  expect(fixture.start).not.toHaveBeenCalled();
  await render(true);
  expect(stop).toHaveBeenCalledOnce();
  expect(fixture.start).toHaveBeenCalledOnce();
});

it('releases history and previews when another computer is selected without stopping its connection', async () => {
  await render(true);
  fixture.request.mockResolvedValue(pagedHistoryDelta(thread));
  await act(async () => { await chat.controller.select(thread); });
  const dispose = vi.fn();
  chat.controller.previewDownloads = { image: vi.fn(), text: vi.fn(), saveImage: vi.fn(), dispose };
  await render(false);
  expect(dispose).not.toHaveBeenCalled();
  await render(false, false);
  expect(chat.state.selected?.turns).toBeUndefined();
  expect(dispose).toHaveBeenCalledOnce();
  expect(fixture.stop).not.toHaveBeenCalled();
  await render(true);
  expect(chat.state.selected?.turns).toHaveLength(1);
  expect(fixture.start).toHaveBeenCalledOnce();
});
