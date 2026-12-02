import { afterEach, expect, it, vi } from 'vitest';
import { guiApi } from '../../../../../shared/conversation/api';
import { withSentMessage } from '../../../../../shared/conversation/sentMessages';
import { continuationInputs, startWithInputs } from './interruptedInput';

afterEach(() => vi.restoreAllMocks());
const resume = { text: 'Continue', images: [], skills: [], continueTurnId: 'first' };
const upload = { kind: 'file' as const, name: 'plan.txt', path: 'plan.txt', data: 'aGVsbG8=' };
const original = { text: 'Read these', skills: [], images: ['data:image/png;base64,QQ=='], attachments: [upload] };
const empty = { id: 'first', status: 'interrupted', items: [] };
const echo = withSentMessage(empty, [{ ...original, id: 'sent' }], 0);
const options = { threadId: 'chat', model: 'new-model', effort: 'high', access: 'read-only' as const };

it('replays the original input and upload with the newly selected model only after verifying the empty stop', async () => {
  const rpc = vi.spyOn(guiApi, 'request').mockResolvedValueOnce({ thread: { id: 'chat', turns: [empty] } })
    .mockResolvedValueOnce({ turn: { id: 'new', status: 'inProgress', items: [] } });
  await startWithInputs(options, await continuationInputs('chat', echo, resume));
  expect(rpc).toHaveBeenLastCalledWith({ operation: 'send', ...options, ...original });
});

it('keeps ordinary continuation when the engine has the input, and rejects a different latest turn', async () => {
  const rpc = vi.spyOn(guiApi, 'request').mockResolvedValueOnce({ thread: { id: 'chat', turns: [
    { ...empty, items: [{ id: 'received', type: 'userMessage' }] }] } });
  expect(await continuationInputs('chat', echo, resume)).toEqual([resume]);
  rpc.mockResolvedValueOnce({ thread: { id: 'chat', turns: [{ ...empty, id: 'another' }] } });
  await expect(continuationInputs('chat', echo, resume)).rejects.toThrow();
  expect(await continuationInputs('chat', echo, original)).toEqual([original]);
  expect(rpc).toHaveBeenCalledTimes(2);
});
