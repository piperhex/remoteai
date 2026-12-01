import { beforeEach, expect, it, vi } from 'vitest';
import { desktopPetReplies } from './replySource';

const mock = vi.hoisted(() => ({
  snapshot: vi.fn(), request: vi.fn(), load: vi.fn(), catalog: vi.fn(), settings: vi.fn(),
  enqueue: vi.fn(), flush: vi.fn(), hold: vi.fn(), saved: vi.fn(),
}));
vi.mock('../pages/codexGui/session', () => ({ getGuiController: () => ({
  getSnapshot: mock.snapshot, loadRemoteThread: mock.load, modelCatalog: { ready: mock.catalog },
  modelSettings: { ready: mock.settings }, queue: { enqueue: mock.enqueue, flush: mock.flush, hold: mock.hold },
  queueJournal: { saved: mock.saved },
}) }));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { request: mock.request } }));

function state(id: string, turnId: string) {
  return { selected: 'other', connection: 'ready', approvals: [], queued: {}, settings: { access: 'default' },
    models: [{ model: 'm', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }],
    conversations: { [id]: { thread: { id }, turns: [{ id: turnId, status: 'completed',
      items: [{ type: 'agentMessage', text: 'Done' }] }] } } };
}
beforeEach(() => {
  vi.clearAllMocks();
  mock.settings.mockResolvedValue({ model: 'm', effort: 'high' });
  mock.request.mockResolvedValue({ suggestion: 'Continue this task' });
  mock.enqueue.mockReturnValue(true);
});

it('shares a completed turn suggestion and accepts only one click for its original conversation', async () => {
  const target = { threadId: 'background', turnId: 'done' };
  mock.snapshot.mockReturnValue(state('background', 'done'));
  const read = () => desktopPetReplies.readPetReply(target);
  const offer = { turnId: target.turnId, text: 'Continue this task' };
  expect(await Promise.all([read(), read()])).toEqual([offer, offer]);
  expect(mock.request).toHaveBeenCalledTimes(1);
  expect(await desktopPetReplies.sendPetReply(target, 'Different text')).toBe(false);
  const sends = await Promise.all([1, 2].map(() => desktopPetReplies.sendPetReply(target, 'Continue this task')));
  expect(sends.sort()).toEqual([false, true]);
  expect(mock.enqueue).toHaveBeenCalledExactlyOnceWith('background',
    { text: 'Continue this task', images: [], skills: [] }, { access: 'default', model: 'm', effort: 'high' });
  expect(mock.flush).toHaveBeenCalledExactlyOnceWith('background');
});

it('discards an outdated turn and keeps an uncertain queue save from being submitted again', async () => {
  const target = { threadId: 'changed', turnId: 'original' };
  mock.snapshot.mockReturnValue(state('changed', 'original'));
  expect(await desktopPetReplies.readPetReply(target)).toEqual({ turnId: 'original', text: 'Continue this task' });
  mock.snapshot.mockReturnValue(state('changed', 'new'));
  expect(await desktopPetReplies.sendPetReply(target, 'Continue this task')).toBe(false);
  expect(mock.enqueue).not.toHaveBeenCalled();
  mock.snapshot.mockReturnValue(state('changed', 'original'));
  mock.saved.mockRejectedValueOnce(new Error('save failed'));
  expect(await desktopPetReplies.sendPetReply(target, 'Continue this task')).toBe(false);
  expect(mock.hold).toHaveBeenCalledExactlyOnceWith('changed');
  expect(await desktopPetReplies.sendPetReply(target, 'Continue this task')).toBe(false);
  expect(mock.flush).not.toHaveBeenCalled();
});
