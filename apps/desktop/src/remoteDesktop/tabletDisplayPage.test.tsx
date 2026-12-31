// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TabletDisplayPage } from '../../../../shared/remote-desktop/views/TabletDisplayPage';
import { t } from '../../../../shared/localization/browserClient';
import type { ChatConnection, ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import type { TabletSelection, TabletStatus } from '../../../../shared/remote-desktop/tablet';

const computer = { deviceId: 'pc', name: 'Office', platform: 'Windows', online: true };
const tablet = { deviceId: 'pad', name: 'Model', platform: 'android', online: true };
const maximum = { width: 3200, height: 2136, fps: 144 };
const slower = { ...maximum, fps: 60 };

it('never offers the local repair action for a remote Mac, including after switching hosts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const mac = { ...computer, platform: 'macos' };
  const other = { ...mac, deviceId: 'remote', name: 'Remote' };
  const failure = { state: 'ended' as const, error: 'client.tabletDisplay.macPermissions' };
  const operations = host();
  operations.overview.mockResolvedValue(failure);
  const request = vi.fn(async () => failure);
  const connect = (_id: string, events: ConnectionEvents) => ({
    start: events.ready, stop: vi.fn(), request,
  } as unknown as ChatConnection);
  try {
    await act(async () => root.render(<TabletDisplayPage devices={[other]} phones={[]}
      connect={connect} onBack={vi.fn()}
      local={{ computer: mac, operations, settings: null, macPermissionIssue: () => <button data-repair /> }} />));
    expect(container.querySelector('[data-repair]')).not.toBeNull();
    await act(async () => container.querySelectorAll<HTMLInputElement>('.td-devices input')[1].click());
    expect(container.querySelector('[data-repair]')).toBeNull();
    expect(container.querySelector('.td-error')?.textContent).toContain(t('client.tabletDisplay.macPermissions'));
    await act(async () => container.querySelector<HTMLButtonElement>('.td-error button')!.click());
    expect(document.querySelector('.ant-popover')?.textContent)
      .toContain(t('client.desktopMacPermissions.macPermissions'));
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith('request', { operation: 'remoteDesktop', action: 'tabletV1',
      request: { action: 'overview' } });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

function host() {
  let status: TabletStatus = { state: 'ended' };
  return {
    overview: vi.fn(async () => status),
    inspect: async () => ({ model: tablet.name, displayName: 'Tablet', modes: [slower, maximum] }),
    connect: vi.fn(async (selection: TabletSelection) => {
      status = { ...selection, state: 'connected', name: 'Tablet', canRefresh: true,
        route: selection.policy === 'lan' ? 'lan' : 'usb',
        toolsVisible: true, codec: 'h265', received: 58.8, decodeMs: 7.25, decodePending: 2, pending: 19,
        hz: 120, fps: selection.mode.fps, decoded: selection.mode.fps - 0.1, bitrate: 60_000_000 };
      return status;
    }),
    setToolsVisible: vi.fn(async (_deviceId: string, visible: boolean) => {
      status = { ...status, toolsVisible: visible };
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
    const scroll = container.querySelector('.td-scroll')!;
    scroll.scrollTop = 213;
    await click('.td-start');
    expect(scroll.scrollTop).toBe(0);
    expect(operations.connect).toHaveBeenCalledWith({ deviceId: tablet.deviceId, mode: slower, policy: 'lan' });
    expect(container.querySelector('.td-host-stats')?.textContent).toContain('59.9');
    expect(container.querySelector('.td-host-mode')?.textContent).toContain('H.265');
    const stats = container.querySelector('.td-host-stats')!.textContent;
    expect(stats).toContain('58.8');
    expect(stats).toContain('7.3');
    expect(stats).not.toContain('19');
    const toggle = '.td-tools [role="switch"]';
    expect(container.querySelector(toggle)?.getAttribute('aria-checked')).toBe('true');
    scroll.scrollTop = 100;
    await click(toggle);
    expect(operations.setToolsVisible).toHaveBeenCalledWith(tablet.deviceId, false);
    await tick(1500);
    expect(container.querySelector(toggle)?.getAttribute('aria-checked')).toBe('false');
    expect(scroll.scrollTop).toBe(100);
    operations.setToolsVisible.mockRejectedValueOnce(new Error('notReady'));
    await click(toggle);
    expect(container.querySelector(toggle)?.getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector('.td-error')).not.toBeNull();
    await click('.td-error button');
    expect(operations.setToolsVisible).toHaveBeenLastCalledWith(tablet.deviceId, true);
    expect(container.querySelector('.td-error')).toBeNull();
    expect(operations.connect).toHaveBeenCalledTimes(1);
    expect(operations.disconnect).not.toHaveBeenCalled();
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

it('hides unavailable receiver controls, follows live capabilities and stops querying when leaving the page',
  async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const container = document.createElement('div');
    const root = createRoot(container);
    const operations = host();
    const legacy: TabletStatus = { state: 'connected', name: 'Tablet', deviceId: tablet.deviceId,
      mode: slower, route: 'usb', fps: 51, pending: 7 };
    operations.overview.mockResolvedValueOnce(legacy)
      .mockResolvedValueOnce({ ...legacy, toolsVisible: true, state: 'paused' })
      .mockResolvedValueOnce({ ...legacy, toolsVisible: false, received: 49.3 });
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]');
    try {
      await act(async () => root.render(<TabletDisplayPage devices={[computer]} phones={[tablet]}
        connect={vi.fn()} onBack={vi.fn()} local={{ computer, operations, settings: null }} />));
      expect(toggle()).toBeNull();
      // The network backlog reported by a legacy PC is not a count of frames waiting for the decoder.
      expect(container.querySelectorAll('.td-host-stats span')).toHaveLength(1);
      await tick();
      expect(toggle()?.disabled).toBe(true);
      await tick();
      expect(toggle()?.getAttribute('aria-checked')).toBe('false');
      expect(toggle()?.disabled).toBe(false);
      expect(container.querySelector('.td-host-stats')?.textContent).toContain('49.3');
      await act(async () => root.render(null));
      await tick();
      expect(operations.overview).toHaveBeenCalledTimes(3);
      expect(operations.connect).not.toHaveBeenCalled();
      expect(operations.setToolsVisible).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
