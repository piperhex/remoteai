// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TabletDisplayPage } from '../../../../shared/remote-desktop/views/TabletDisplayPage';
import type { TabletSelection, TabletStatus } from '../../../../shared/remote-desktop/tablet';

const computer = { deviceId: 'pc', name: 'Office', platform: 'Windows', online: true };
const tablet = { deviceId: 'pad', name: 'Model', platform: 'android', online: true };
const maximum = { width: 3200, height: 2136, fps: 144 };
const slower = { ...maximum, fps: 60 };

function host() {
  let status: TabletStatus = { state: 'ended' };
  return {
    overview: async () => status,
    inspect: async () => ({ model: tablet.name, displayName: 'Tablet', modes: [slower, maximum] }),
    connect: vi.fn(async (selection: TabletSelection) => {
      status = { ...selection, state: 'connected', name: 'Tablet', canRefresh: true,
        route: selection.policy === 'lan' ? 'lan' : 'usb',
        hz: 120, fps: selection.mode.fps, decoded: selection.mode.fps - 0.1, bitrate: 60_000_000 };
      return status;
    }),
    refresh: vi.fn(async () => { status = { ...status, hz: 144 }; }),
    disconnect: vi.fn(async () => { status = { state: 'ended' }; }),
  };
}

it('selects the full panel mode, sends the chosen settings and follows the active display', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const operations = host();
  const click = (selector: string) => act(async () => container.querySelector<HTMLElement>(selector)!.click());
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await act(async () => root.render(
      <TabletDisplayPage devices={[computer, { ...computer, deviceId: 'other', name: 'Studio' }]}
        phones={[tablet]} connect={vi.fn()} onBack={vi.fn()}
        local={{ computer, operations, settings: null }} />,
    ));
    await tick(200);
    expect(container.querySelectorAll('.td-devices label')).toHaveLength(3);
    expect(container.querySelectorAll('.td-devices input:checked')).toHaveLength(2);
    expect(container.querySelectorAll('.td-devices')[1].textContent).toBe('Tablet');
    expect(container.querySelector('.td-modes label:has(input:checked)')?.textContent).toContain('144');
    await click('.td-policies label:last-child');
    await click('.td-modes label:last-child');
    await click('.td-start');
    expect(operations.connect).toHaveBeenCalledWith({ deviceId: tablet.deviceId, mode: slower, policy: 'lan' });
    expect(container.querySelector('.td-host-stats')?.textContent).toContain('59.9');
    expect(container.querySelector('.td-refresh')).toBeNull();
    await click('.td-start');
    expect(operations.disconnect).toHaveBeenCalledWith(tablet.deviceId);
    await tick(200);
    await click('.td-start');
    expect(operations.connect).toHaveBeenLastCalledWith({ deviceId: tablet.deviceId, mode: maximum, policy: 'auto' });
    await click('.td-refresh button');
    expect(operations.refresh).toHaveBeenCalledWith(tablet.deviceId);
    await tick(1500);
    expect(container.querySelector('.td-refresh')).toBeNull();
    expect(container.querySelector('.td-host-stats')?.textContent).toContain('144.0');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
