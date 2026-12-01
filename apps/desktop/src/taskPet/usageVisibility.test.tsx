// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePetUsage } from '../../../../shared/companionPet/usePetUsage';
import { type PetUsageSource, type PetUsageSnapshot, UNAVAILABLE_PET_USAGE } from '../../../../shared/companionPet/usage';

let root: Root;
let mount: HTMLDivElement;

function View({ source, enabled }: { source: PetUsageSource; enabled: boolean }) {
  const state = usePetUsage(source, enabled);
  return <button onClick={state?.refresh}>{state?.snapshot?.kind}</button>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount);
});

afterEach(() => {
  act(() => root.unmount());
  mount.remove();
  Reflect.deleteProperty(document, 'fullscreenElement');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reuses a pending read across opt-out and opt-in, then performs the queued explicit refresh', async () => {
  let resolve!: (snapshot: PetUsageSnapshot) => void;
  const read = vi.fn(() => new Promise<PetUsageSnapshot>(done => { resolve = done; }));
  const refresh = vi.fn(async () => UNAVAILABLE_PET_USAGE);
  const source = { read, refresh };
  for (const enabled of [true, false, true]) await act(async () => root.render(<View source={source} enabled={enabled} />));
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => mount.querySelector('button')!.click());
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => resolve(UNAVAILABLE_PET_USAGE));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(mount.textContent).toBe('unavailable');
});

it('loads nothing while disabled or fullscreen and resumes on leaving fullscreen', async () => {
  const read = vi.fn(async () => UNAVAILABLE_PET_USAGE);
  const source = { read, refresh: read };
  await act(async () => root.render(<View source={source} enabled={false} />));
  Object.defineProperty(document, 'fullscreenElement', { value: document.body, configurable: true });
  await act(async () => root.render(<View source={source} enabled />));
  await act(async () => { vi.advanceTimersByTime(120_000); });
  expect(read).not.toHaveBeenCalled();
  Reflect.deleteProperty(document, 'fullscreenElement');
  await act(async () => { document.dispatchEvent(new Event('fullscreenchange')); });
  expect(read).toHaveBeenCalledTimes(1);
});
