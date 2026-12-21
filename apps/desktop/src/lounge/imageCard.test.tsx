// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoungeController } from '../../../../shared/lounge/controller';
import { useLoungeImageTransfer } from '../../../../shared/lounge/useLoungeImageTransfer';
import type { LoungeMessage, LoungeSnapshot } from '../../../../shared/lounge/types';
import type { LoungeAttachment } from '../../../../shared/lounge/attachments';

const file: LoungeAttachment = { id: 'image', device: 'sender', name: 'image.png', kind: 'image',
  mime: 'image/png', size: 3617, grant: 'grant' };
const sender = { id: 'bob', account: 'bob@example.test' };
const message: LoungeMessage = { type: 'message', id: 'message', sender, text: '', images: [],
  recipient: { id: 'alice', account: 'alice@example.test' }, sentAt: new Date().toISOString(), attachments: [file] };

let controller: LoungeController;
let root: ReturnType<typeof createRoot>;
let state: LoungeSnapshot;
let card: ReturnType<typeof useLoungeImageTransfer>;
const listeners = new Set<() => void>();
function ImageCard() {
  card = useLoungeImageTransfer(file, message, controller);
  return null;
}
async function update(change: Partial<LoungeSnapshot>) {
  await act(async () => {
    state = { ...state, ...change };
    for (const notify of listeners) notify();
  });
}
const online = (value: boolean) => update({ contacts: [{ user: sender, direct: true, online: value }] });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  controller = new LoungeController(undefined);
  state = { ...controller.snapshot(), status: 'connected', attachmentsAvailable: true,
    contacts: [{ user: sender, direct: true, online: false }] };
  vi.spyOn(controller, 'snapshot').mockImplementation(() => state);
  vi.spyOn(controller, 'subscribe').mockImplementation(notify => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  });
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  expect(listeners.size).toBe(0);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('retries a failed private photo once when its sender comes back online, ignoring unrelated presence', async () => {
  const read = vi.spyOn(controller.attachments, 'image').mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue('file:///saved.png');
  await act(async () => root.render(<ImageCard />));
  expect(card.failed).toBe(true);
  await update({ contacts: [{ user: { id: 'other', account: 'other' }, direct: true, online: true }] });
  await online(false);
  expect(read).toHaveBeenCalledOnce();
  await online(true);
  expect(card.uri).toBe('file:///saved.png');
  expect(listeners.size).toBe(0);
  await online(true);
  expect(read).toHaveBeenCalledTimes(2);
});

it('recovers a failed history read on login without following an explicit cancellation', async () => {
  state.status = 'connecting';
  const read = vi.spyOn(controller.attachments, 'image').mockRejectedValueOnce(new Error('unavailable'))
    .mockImplementation(() => new Promise(() => {}));
  await act(async () => root.render(<ImageCard />));
  expect(card.failed).toBe(true);
  await update({ status: 'connected' });
  expect(card.busy).toBe(true);
  await act(async () => card.cancel());
  await update({ status: 'connecting' });
  await update({ status: 'connected' });
  await online(true);
  expect(card.busy).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
});
