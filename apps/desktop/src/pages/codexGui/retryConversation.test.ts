// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GuiController } from './controller';
import { guiApi } from '../../../../../shared/conversation/api';
import { testModels } from '../../../../../shared/conversation/testing/models';
import { conversationRetryState, retryConversation } from './ConversationRetryProvider';
import { CONTINUE_MESSAGE } from '../../../../../shared/conversation/continuation';
import { MODEL_CAPACITY_MESSAGE } from '../../../../../shared/conversation/requestError';
import type { GuiEvent, GuiState, Thread } from '../../../../../shared/conversation/types';

vi.mock('../../../../../shared/conversation/api', () => ({ guiApi: { connect: vi.fn(), request: vi.fn(), subscribe: vi.fn(), respond: vi.fn() } }));
let controller: GuiController;
let receive: (event: GuiEvent) => void;
const target = { threadId: 'one', turnId: 'failed' };
const thread: Thread = { id: 'one', cwd: '/project', updatedAt: 1, preview: '',
  turns: [{ id: 'failed', status: 'failed', items: [], error: { message: 'HTTP 502' } }] };
beforeEach(async () => {
  vi.resetAllMocks();
  localStorage.clear();
  controller = new GuiController();
  vi.spyOn(controller.titles, 'generate').mockResolvedValue();
  vi.mocked(guiApi.connect).mockResolvedValue([]);
  vi.mocked(guiApi.subscribe).mockImplementation(async callback => { receive = callback; return vi.fn<() => void>(); });
  vi.mocked(guiApi.request).mockImplementation(async request => {
    if (request.operation === 'models') return { data: testModels, nextCursor: null };
    if (request.operation === 'list') return { data: [], nextCursor: null };
    if (request.operation === 'send') return { turn: { id: 'continued', status: 'inProgress', items: [] } };
    return { thread };
  });
  await controller.connect();
  await controller.select('one');
});
afterEach(() => { controller.dispose(); vi.useRealTimers(); });

it('continues the same conversation using current settings and cancels automatic retry first', async () => {
  controller.settings({ model: testModels[0].model, effort: 'high', access: 'read-only' });
  const cancel = vi.spyOn(controller.capacityRetry, 'cancel');
  expect(await retryConversation(controller, target)).toBe(true);
  expect(cancel).toHaveBeenCalled();
  expect(guiApi.request).toHaveBeenCalledWith(expect.objectContaining({ operation: 'send', threadId: 'one',
    text: CONTINUE_MESSAGE, images: [], model: testModels[0].model, effort: 'high', access: 'read-only' }));
  expect(await retryConversation(controller, target)).toBe(false);
  expect(controller.getSnapshot().conversations.one.activeTurn).toBe('continued');
});

it('rejects stale actions after another turn starts or the selection changes', async () => {
  receive({ method: 'turn/started', params: { threadId: 'one',
    turn: { id: 'new', status: 'inProgress', items: [] } } });
  expect(await retryConversation(controller, target)).toBe(false);
  controller.newConversation();
  expect(await retryConversation(controller, target)).toBe(false);
  expect(vi.mocked(guiApi.request).mock.calls.filter(([request]) => request.operation === 'send')).toHaveLength(0);
});

it('targets only the current stream deadline and leaves the automatic attempt to Codex', async () => {
  vi.useFakeTimers();
  const retryAtMs = Date.now() + 180_000;
  const live = { threadId: 'one', turnId: 'busy', retryAtMs };
  receive({ method: 'turn/started', params: { threadId: 'one', turn: { id: 'busy', status: 'inProgress', items: [] } } });
  receive({ method: 'error', params: { ...live, willRetry: true, error: { message: 'Reconnecting... 1/5', retryAtMs } } });
  expect(await retryConversation(controller, { ...live, retryAtMs: retryAtMs - 1 })).toBe(false);
  vi.mocked(guiApi.request).mockResolvedValueOnce(true);
  expect(await retryConversation(controller, live)).toBe(true);
  expect(guiApi.request).toHaveBeenCalledWith({ ...live, operation: 'retryCapacity' });
  vi.advanceTimersByTime(180_000);
  expect(await retryConversation(controller, live)).toBe(false);
  expect(guiApi.request).not.toHaveBeenCalledWith(expect.objectContaining({ operation: 'send' }));
});

it('cancels the capacity countdown before a manual retry so it cannot submit again', async () => {
  vi.useFakeTimers();
  receive({ method: 'turn/started', params: { threadId: 'one',
    turn: { id: 'capacity', status: 'inProgress', items: [] } } });
  receive({ method: 'turn/completed', params: { threadId: 'one',
    turn: { id: 'capacity', status: 'failed', items: [], error: { message: MODEL_CAPACITY_MESSAGE } } } });
  expect(controller.getSnapshot().capacityRetry?.seconds).toBe(1);
  expect(await retryConversation(controller, { threadId: 'one', turnId: 'capacity' })).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(controller.getSnapshot().capacityRetry).toBeUndefined();
  expect(vi.mocked(guiApi.request).mock.calls.filter(([request]) => request.operation === 'send')).toHaveLength(1);
});

it('lets the host own the connection timer and scopes cancellation to one error', async () => {
  vi.useFakeTimers();
  const threadId = 'one';
  const turnId = 'socket';
  const errorId = 'failure';
  const retryAtMs = Date.now() + 3000;
  const live = { threadId, turnId, errorId, retryAtMs };
  const error = { eventId: errorId, message: 'client.proxyWebSocket.interrupted' };
  receive({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress', items: [] } } });
  receive({ method: 'error', params: { threadId, turnId, willRetry: false, error } });
  receive({ method: 'turn/completed', params: { threadId, turn: {
    id: turnId, status: 'failed', items: [], error, connectionRetry: { errorId, retryAtMs, attempt: 2 },
  } } });
  const current = () => conversationRetryState(controller.getSnapshot()).target;
  expect(current()).toEqual(live);
  const clear = (errorId: string) => receive({
    method: 'turn/connectionRetry/cleared', params: { threadId, turnId, errorId },
  });
  clear('stale');
  expect(current()).toEqual(live);
  expect(await retryConversation(controller, { threadId, turnId })).toBe(false);
  vi.mocked(guiApi.request).mockResolvedValueOnce(true);
  expect(await retryConversation(controller, live, true)).toBe(true);
  expect(guiApi.request).toHaveBeenCalledWith({ operation: 'retryStream', threadId, turnId, errorId, cancel: true });
  clear(errorId);
  expect(current()).toEqual({ threadId, turnId });
  expect(await retryConversation(controller, live)).toBe(false);
  expect(await retryConversation(controller, { threadId, turnId }, true)).toBe(false);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(guiApi.request).not.toHaveBeenCalledWith(expect.objectContaining({ operation: 'send' }));
});

it.each<Partial<GuiState>>([{ sending: true }, { connection: 'offline' }, { archived: true },
  { compacting: 'one' }, { workspaceBusy: true }, { modelSettingsLoading: true }])(
  'blocks retry while busy: %j', patch => {
  expect(conversationRetryState({ ...controller.getSnapshot(), ...patch }).disabled).toBe(true);
});
