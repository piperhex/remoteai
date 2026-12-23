// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_REMINDER_MESSAGE, updatePetReminder } from '../../../../shared/companionPet/preferences';
import { usePetReminder } from '../../../../shared/companionPet/usePetReminder';

let root: Root;
let mount: HTMLDivElement;
const minute = 60_000;
const deliveryKey = 'remoteai:companion-pet-reminder-delivery';

function View({ expanded }: { expanded: boolean }) {
  const reminder = usePetReminder(expanded);
  return <>
    {reminder.visible && <p>{reminder.message}</p>}
    {reminder.bell && <button onClick={reminder.preview} />}
  </>;
}

function render(expanded = false) {
  act(() => root.render(<View expanded={expanded} />));
}

function update(changes: Parameters<typeof updatePetReminder>[0]) {
  act(() => { expect(updatePetReminder(changes)).toBe(true); });
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mount = document.createElement('div');
  root = createRoot(mount);
  update({ enabled: true, minutes: 1, message: 'first' });
  render();
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fullscreenElement');
  Reflect.deleteProperty(navigator, 'locks');
  localStorage.clear();
});

it('keeps the delivered message through edits and preview, then replaces an uncleared bell on time', async () => {
  await advance(minute);
  update({ message: 'second' });
  expect(mount.textContent).toBe('first');
  expect(localStorage.getItem(deliveryKey)).not.toContain('first');
  await advance(30_000);
  expect(mount.textContent).toBe('');
  update({ message: 'third' });
  act(() => mount.querySelector('button')!.click());
  expect(mount.textContent).toBe('first');
  await advance(30_000);
  expect(mount.textContent).toBe('third');
  expect(mount.querySelector('button')).toBeNull();
});

it('captures edits made during deferral and starts the next interval from actual display', async () => {
  render(true);
  await advance(minute * 2);
  expect(mount.textContent).toBe('');
  update({ message: '  changed  ' });
  render();
  expect(mount.textContent).toBe('changed');
  update({ message: '   ' });
  await advance(minute - 1);
  expect(mount.textContent).toBe('');
  await advance(1);
  expect(mount.textContent).toBe(DEFAULT_REMINDER_MESSAGE);
});

it('resets when disabled or rescheduled and waits a full interval on remount', async () => {
  await advance(minute);
  update({ enabled: false });
  expect(mount.textContent).toBe('');
  await advance(minute);
  update({ enabled: true });
  await advance(minute / 2);
  update({ minutes: 2 });
  await advance(minute);
  act(() => root.render(null));
  render();
  await advance(2 * minute - 1);
  expect(mount.textContent).toBe('');
  await advance(1);
  expect(mount.textContent).toBe('first');
});

it('rechecks the last delivery when leaving fullscreen even if the storage event was missed', async () => {
  Object.defineProperty(document, 'fullscreenElement', { value: document.body, configurable: true });
  await advance(minute);
  expect(mount.textContent).toBe('');
  localStorage.setItem(deliveryKey, JSON.stringify({ at: Date.now(), owner: 'other' }));
  await advance(10_000);
  Reflect.deleteProperty(document, 'fullscreenElement');
  act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
  expect(mount.textContent).toBe('');
  await advance(50_000);
  expect(mount.textContent).toBe('first');
});

it('accepts a recent delivery from a sibling clock slightly ahead but ignores a damaged future timestamp', async () => {
  await advance(minute - 5);
  localStorage.setItem(deliveryKey, JSON.stringify({ at: Date.now() + 10, owner: 'other' }));
  await advance(5);
  expect(mount.textContent).toBe('');
  localStorage.setItem(deliveryKey, JSON.stringify({ at: Date.now() + 10 * minute, owner: 'other' }));
  await advance(minute + 5);
  expect(mount.textContent).toBe('first');
});

it('clears an old bell on sibling delivery and does not replay it when the tab becomes visible', async () => {
  await advance(minute);
  await advance(30_000);
  expect(mount.querySelector('button')).toBeTruthy();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await advance(30_000);
  localStorage.setItem(deliveryKey, JSON.stringify({ at: Date.now(), owner: 'other' }));
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: deliveryKey })); });
  expect(mount.querySelector('button')).toBeNull();
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(mount.textContent).toBe('');
  await advance(minute);
  expect(mount.textContent).toBe('first');
});

function deferredLock() {
  let release!: () => void;
  const request = vi.fn((_key: string, callback: () => void) => new Promise<void>(resolve => {
    release = () => { callback(); resolve(); };
  }));
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  return { request, grant: () => release() };
}

it('ignores an outstanding lock callback after unmount', async () => {
  const { request, grant } = deferredLock();
  await advance(minute);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(request).toHaveBeenCalledTimes(1);
  act(() => root.render(null));
  grant();
  expect(localStorage.getItem(deliveryKey)).toBeNull();
});

it('resumes if the tab becomes visible between the lock callback and transaction completion', async () => {
  const { request, grant } = deferredLock();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  await advance(minute);
  hidden.mockReturnValue(true);
  grant();
  expect(mount.textContent).toBe('');
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(request).toHaveBeenCalledTimes(2);
  act(() => grant());
  expect(mount.textContent).toBe('first');
});

it('keeps reminding after a denied lock, corrupt storage and a clock adjustment', async () => {
  const request = vi.fn().mockRejectedValue(new Error('denied'));
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  localStorage.setItem(deliveryKey, '{');
  vi.setSystemTime(Date.now() - 2 * minute);
  await advance(minute);
  expect(mount.textContent).toBe('first');
  update({ message: 'second' });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('read-only'); });
  await advance(minute);
  expect(mount.textContent).toBe('second');
});
