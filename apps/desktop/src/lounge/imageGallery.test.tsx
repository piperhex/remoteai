// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { historyPosition } from '../../../../shared/lounge/archive';
import type { LoungeAttachment } from '../../../../shared/lounge/attachments';
import { LoungeController } from '../../../../shared/lounge/controller';
import { adjacentLoungeImage, type LoungeImageSelection } from '../../../../shared/lounge/imageGallery';
import type { LoungeMessage, LoungeSession } from '../../../../shared/lounge/types';
import { useLoungeImageGallery } from '../../../../shared/lounge/useLoungeImageGallery';

const bob = { id: 'bob', account: 'bob' };
const file = (id: string, kind: LoungeAttachment['kind'] = 'image'): LoungeAttachment =>
  ({ id, name: id, kind, device: 'host', size: 1, mime: 'image/png' });
function message(index: number, images: string[] = [], attachments?: LoungeAttachment[]): LoungeMessage {
  return { id: String(index), type: 'message', sender: bob, text: '', images, attachments,
    sentAt: new Date(1700000000000 + index).toISOString() };
}

const selection = (message: LoungeMessage, slot = 0) => ({ message, slot, uri: message.images[slot] });
function fixture(messages: LoungeMessage[], session?: LoungeSession) {
  const controller = new LoungeController(session);
  let state = { ...controller.snapshot(), messages };
  const listeners = new Set<() => void>();
  vi.spyOn(controller, 'snapshot').mockImplementation(() => state);
  vi.spyOn(controller, 'subscribe').mockImplementation(listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const update = (change: Partial<typeof state>) => {
    state = { ...state, ...change };
    listeners.forEach(listener => listener());
  };
  const find = (current: LoungeImageSelection, direction: 'previous' | 'next') =>
    adjacentLoungeImage({ current, direction, controller, signal: new AbortController().signal, missing: new Set() });
  return { controller, update, find };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('follows bubble order by occurrence, skipping files, missing originals and other conversations', async () => {
  const first = message(1, ['same']);
  const privateMessage = { ...message(2, ['private']), conversation: bob.id };
  const mixed = message(4, ['same', 'other'], [file('document', 'file'), file('cached'), file('cancelled')]);
  const { find, controller } = fixture([first, privateMessage, message(3), mixed]);
  const read = vi.spyOn(controller.attachments, 'storedImage').mockImplementation(async id => {
    if (id === 'cached') return 'file://photo';
    throw new Error('not saved');
  });
  const transfer = vi.spyOn(controller.attachments, 'image');
  const cached = { message: mixed, slot: 'cached', uri: 'file://photo' };
  expect(await find(selection(first), 'next')).toEqual(cached);
  expect(await find(cached, 'previous')).toEqual(selection(first));
  expect(await find(cached, 'next')).toEqual(selection(mixed));
  expect(await find(selection(mixed), 'previous')).toEqual(cached);
  expect(await find(selection(mixed), 'next')).toEqual(selection(mixed, 1));
  expect(read).not.toHaveBeenCalledWith('document');
  expect(transfer).not.toHaveBeenCalled();
});

it('continues through older pages and takes the nearest newer message from newest-first history', async () => {
  const old = message(1, ['a', 'b']);
  const text = message(2);
  const first = message(3, ['c']);
  const last = message(4, ['d']);
  const { controller, find } = fixture([first, last]);
  const page = vi.spyOn(controller, 'searchHistory')
    .mockResolvedValueOnce({ messages: [text], next: historyPosition(text) })
    .mockResolvedValueOnce({ messages: [old] })
    .mockResolvedValueOnce({ messages: [last, first, text] });
  expect(await find(selection(first), 'previous')).toEqual(selection(old, 1));
  expect(await find(selection(old, 1), 'next')).toEqual(selection(first));
  expect(page.mock.calls.map(([query]) => query)).toMatchObject([
    { conversation: '', before: historyPosition(first) }, { conversation: '', before: historyPosition(text) },
    { conversation: '', after: historyPosition(old) },
  ]);
});

it('keeps arrival order without wrapping when live images share an archive timestamp', async () => {
  const first = { ...message(2, ['a']), conversation: '' };
  const last = { ...message(1, ['b']), sentAt: first.sentAt };
  const { find, controller } = fixture([first, last]);
  vi.spyOn(controller, 'searchHistory').mockResolvedValue({ messages: [last] });
  expect(await find(selection(first), 'previous')).toBeUndefined();
  expect(await find(selection(first), 'next')).toEqual(selection(last));
  expect(await find(selection(last), 'next')).toBeUndefined();
});

async function mount(messages: LoungeMessage[], session?: LoungeSession) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { controller, update } = fixture(messages, session);
  const root = createRoot(document.createElement('div'));
  const close = vi.fn();
  let gallery: ReturnType<typeof useLoungeImageGallery>;
  const initial = selection(messages[0]);
  function Preview() {
    gallery = useLoungeImageGallery({ controller, initial, close });
    return null;
  }
  await act(async () => root.render(<Preview />));
  return { controller, update, close, gallery: () => gallery, unmount: () => act(() => root.unmount()) };
}

it('includes a newly stored original without polling on text messages or restarting a transfer', async () => {
  const first = message(1, ['first']);
  const pending = file('pending');
  const second = message(2, [], [pending]);
  const get = vi.fn(async (): Promise<string | undefined> => undefined);
  const preview = await mount([first, second], {
    baseUrl: 'https://lounge.test', authorize: async () => ({ ticket: 'test' }),
    attachmentImages: { get, put: vi.fn(), sink: vi.fn() },
  });
  const { controller, update, gallery } = preview;
  try {
    expect(gallery()?.navigation.next).toBeUndefined();
    const search = vi.spyOn(controller, 'searchHistory');
    await act(async () => update({ messages: [first, second, message(3)] }));
    expect(get).toHaveBeenCalledTimes(1);
    expect(search).not.toHaveBeenCalled();
    get.mockResolvedValue('file://saved');
    await act(async () => { await controller.attachments.image(pending, second); });
    await act(async () => gallery()?.navigation.next?.());
    expect(gallery()?.uri).toBe('file://saved');
    vi.spyOn(controller, 'retainsHistory').mockImplementation(value => value !== second);
    await act(async () => update({ messages: [first], historyDeletionRevision: 1 }));
    expect(gallery()).toBeUndefined();
    expect(preview.close).toHaveBeenCalledOnce();
  } finally { preview.unmount(); }
});

it('updates while open, discards stale reads, and closes instead of paging into the next private chat', async () => {
  const first = message(1, ['same', 'same']);
  const preview = await mount([first]);
  const { controller, gallery, update } = preview;
  try {
    const initialKey = gallery()?.key;
    await act(async () => gallery()?.navigation.next?.());
    expect(gallery()?.key).not.toBe(initialKey);
    expect(gallery()?.navigation.next).toBeUndefined();
    let finish!: (uri: string) => void;
    vi.spyOn(controller.attachments, 'storedImage').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await act(async () => update({ messages: [first, message(2, [], [file('pending')])] }));
    await act(async () => update({ messages: [first, message(3, ['new'])] }));
    await act(async () => finish('stale'));
    await act(async () => gallery()?.navigation.next?.());
    expect(gallery()?.uri).toBe('new');
    await act(async () => update({ conversation: bob.id, messages: [] }));
    expect(gallery()).toBeUndefined();
    expect(preview.close).toHaveBeenCalledOnce();
  } finally { preview.unmount(); }
});
