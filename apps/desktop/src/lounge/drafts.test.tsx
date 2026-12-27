// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoungeController } from '../../../../shared/lounge/controller';
import { useComposerDraft, type ComposerDraftState } from '../../../../shared/lounge/useComposerDraft';
import { useLoungeDrafts } from '../../../../shared/lounge/useLoungeDrafts';
import type { LoungeDraft, LoungeSnapshot } from '../../../../shared/lounge/types';
import { quoteMessage } from '../../../../shared/lounge/reply';

let controller: LoungeController;
let state: LoungeSnapshot;
let root: ReturnType<typeof createRoot>;
let editor: ReturnType<typeof useComposerDraft>;
let draftState: ComposerDraftState;
const reply = quoteMessage({ type: 'message', id: 'original', sender: { id: 'bob', account: 'bob' },
  text: 'quoted message', images: [], sentAt: '2026-11-08T00:00:00Z' });

function Editor({ external }: { external: ComposerDraftState }) {
  editor = useComposerDraft(external);
  return null;
}
function Harness() {
  draftState = useLoungeDrafts(controller, state);
  return <Editor key={`${state.user?.id}:${state.conversation}`} external={draftState} />;
}
const render = () => act(() => root.render(<Harness />));
function select(conversation: string) { state = { ...state, conversation }; render(); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  controller = new LoungeController(undefined);
  state = { ...controller.snapshot(), user: { id: 'alice', account: 'alice' } };
  vi.spyOn(controller, 'snapshot').mockImplementation(() => state);
  root = createRoot(document.createElement('div'));
  render();
});
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps independent text, images and quotes through group and private conversation switches', () => {
  act(() => { editor.setText('group draft'); editor.setImages(['group image']); });
  act(() => draftState.change(current => ({ ...current, reply })));
  select('bob'); expect(editor.text).toBe('');
  act(() => editor.setText('bob draft'));
  select('carol'); act(() => editor.setText('carol draft'));
  select('');
  expect(draftState.draft).toEqual({ text: 'group draft', images: ['group image'], reply });
  select('bob'); expect(editor.text).toBe('bob draft'); expect(editor.images).toEqual([]);
  select('carol'); expect(editor.text).toBe('carol draft');
});

function deferredSend() {
  let resolve!: () => void;
  let reject!: () => void;
  const pending = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  const send = vi.fn((_message: LoungeDraft) => pending);
  return { send, resolve, reject };
}

it('detaches a draft before confirmation and preserves even an identical edit after remounting', async () => {
  act(() => { editor.setText('submitted'); editor.setImages(['sent image']); });
  act(() => draftState.change(current => ({ ...current, reply })));
  const sent = draftState.draft;
  const delivery = deferredSend();
  act(() => { void editor.submit(delivery.send); });
  expect(delivery.send).toHaveBeenCalledWith(sent);
  expect(editor.text).toBe(''); expect(editor.images).toEqual([]); expect(draftState.draft.reply).toBeUndefined();
  select('bob'); act(() => editor.setText('other conversation'));
  select(''); expect(editor.busy).toBe(true);
  act(() => editor.setText('submitted'));
  await act(async () => delivery.resolve());
  expect(editor.busy).toBe(false);
  expect(draftState.draft).toEqual({ text: 'submitted', images: [] });
  select('bob'); expect(editor.text).toBe('other conversation');
});

it('consumes one render only once even if a second event arrives after a fast send', async () => {
  act(() => editor.setText('hello'));
  const submit = editor.submit;
  const send = vi.fn(async () => {});
  await act(async () => {
    const first = submit(send);
    expect(await submit(send)).toBe(false);
    expect(await first).toBe(true);
    expect(await submit(send)).toBe(false);
  });
  expect(send).toHaveBeenCalledOnce();
  act(() => editor.setText('hello'));
  await act(async () => { expect(await editor.submit(send)).toBe(true); });
  expect(send).toHaveBeenCalledTimes(2);
});

it('restores a rejected message in its original conversation with its images and quote', async () => {
  act(() => draftState.change({ text: 'original', images: ['image'], reply }));
  const delivery = deferredSend();
  act(() => { void editor.submit(delivery.send); });
  select('bob'); act(() => editor.setText('other conversation'));
  await act(async () => delivery.reject());
  expect(editor.text).toBe('other conversation');
  select('');
  expect(draftState.draft).toMatchObject({
    text: 'original', images: ['image'], reply, error: 'client.lounge.sendFailed',
  });
  expect(editor.failed).toBeUndefined();
});

it('retries a failed snapshot separately from edits made during delivery', async () => {
  const original = { text: 'original', images: ['image'], reply };
  act(() => draftState.change(original));
  const delivery = deferredSend();
  act(() => { void editor.submit(delivery.send); });
  act(() => editor.setText('new'));
  await act(async () => delivery.reject());
  expect(editor.text).toBe('new');
  expect(editor.failed).toEqual(original);
  select('bob'); select('');
  const retry = deferredSend();
  act(() => { void editor.submit(retry.send, true); });
  expect(retry.send).toHaveBeenCalledExactlyOnceWith(original);
  act(() => editor.setText('new draft'));
  await act(async () => retry.resolve());
  expect(editor.failed).toBeUndefined();
  expect(editor.text).toBe('new draft');
});

it('keeps an edited draft intact when a retry fails and the previous message is dismissed', async () => {
  act(() => editor.setText('original'));
  const delivery = deferredSend();
  act(() => { void editor.submit(delivery.send); });
  act(() => { editor.setText('next'); editor.setImages(['new image']); });
  act(() => draftState.change(current => ({ ...current, reply })));
  await act(async () => delivery.reject());
  const retry = deferredSend();
  act(() => { void editor.submit(retry.send, true); });
  expect(retry.send).toHaveBeenCalledExactlyOnceWith({ text: 'original', images: [], reply: undefined });
  await act(async () => retry.reject());
  expect(editor.failed?.text).toBe('original');
  act(() => editor.dismiss());
  expect(editor.error).toBeUndefined();
  expect(editor.failed).toBeUndefined();
  expect(draftState.draft).toMatchObject({ text: 'next', images: ['new image'], reply });
});

it('applies late image preparation to its original draft without losing edits made after returning', () => {
  act(() => editor.setText('group draft'));
  const addImages = editor.setImages;
  select('bob'); act(() => editor.setImages(['bob image']));
  select(''); act(() => editor.setText('edited group draft'));
  act(() => addImages(current => [...current, 'prepared image']));
  expect(draftState.draft).toEqual({ text: 'edited group draft', images: ['prepared image'] });
  select('bob'); expect(editor.images).toEqual(['bob image']);
});

it('removes deleted drafts and ignores late updates from before the deletion', () => {
  act(() => editor.setText('group draft'));
  select('bob'); act(() => editor.setText('deleted draft'));
  const stale = editor.setText;
  state = { ...state, conversation: '', deletedConversations: { bob: 1 } }; render();
  expect(editor.text).toBe('group draft');
  act(() => stale('late result'));
  select('bob'); expect(editor.text).toBe('');
  act(() => editor.setText('new conversation draft'));
  select(''); select('bob'); expect(editor.text).toBe('new conversation draft');
});

it('isolates drafts when the account or controller changes and ignores old callbacks', () => {
  act(() => editor.setText('alice draft'));
  const stale = editor.setText;
  state = { ...state, user: { id: 'other', account: 'other' } }; render();
  expect(editor.text).toBe('');
  act(() => { editor.setText('other draft'); stale('late alice edit'); });
  expect(editor.text).toBe('other draft');
  controller = new LoungeController(undefined);
  vi.spyOn(controller, 'snapshot').mockImplementation(() => state);
  render(); expect(editor.text).toBe('');
});
