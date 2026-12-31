// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { getLanguage, setLanguage, t } from '../../../../shared/localization/browserClient';
import type { TabletStatus } from '../../../../shared/remote-desktop/tablet';
import DesktopTabletDisplayPage from './DesktopTabletDisplayPage';

const { call, overview, connect } = vi.hoisted(() => ({
  call: vi.fn(),
  overview: vi.fn(async (): Promise<TabletStatus> => ({ state: 'ended' })),
  connect: vi.fn(),
}));

vi.mock('../api/backend', () => ({ invoke: call }));
vi.mock('../../../../shared/platform/localBackend', () => ({ isDesktopApp: true }));
vi.mock('../remoteDesktop/tabletHost', () => ({ localTablet: { overview, connect,
  inspect: async () => ({ model: 'Pad', modes: [{ width: 1920, height: 1080, fps: 60 }] }),
} }));
vi.mock('./codexGui/remote/desktopChatConnection', () => ({ desktopChatConnection: vi.fn() }));

const access = { enabled: true, control: true };
const grants = { screenRecording: true, accessibility: true };
const container = document.createElement('div');
let root: ReturnType<typeof createRoot> | undefined;

async function open(platform: string, withTablet = false, strict = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const localDevice = { deviceId: 'source', name: 'Studio', platform, online: true };
  const tablet = { deviceId: 'tablet', name: 'Pad', platform: 'android', online: true };
  const computers = {
    identity: null, localDevice, devices: [localDevice], current: localDevice,
    phones: withTablet ? [tablet] : [],
    authenticated: true, loading: false, error: '', refresh: vi.fn(), choose: vi.fn(), login: vi.fn(),
  };
  document.body.append(container);
  root = createRoot(container);
  const page = <DesktopTabletDisplayPage computers={computers} onBack={vi.fn()} />;
  await act(async () => root!.render(strict ? <StrictMode>{page}</StrictMode> : page));
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('uses the Mac directly and rechecks grants after returning from System Settings', async () => {
  call.mockResolvedValueOnce(access).mockResolvedValueOnce({ ...grants, accessibility: false });
  await open('darwin');
  expect(overview).toHaveBeenCalledOnce();
  expect(container.querySelectorAll('.td-devices label')).toHaveLength(1);
  const message = 'client.remoteDesktop.enableAccessibilityInRemoteSettingsOnYourMacThenReconnect';
  const original = getLanguage();
  try {
    for (const language of ['zh', 'en', 'ja', 'ru'] as const) {
      await act(async () => { setLanguage(language); });
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(t(message));
      expect(container.querySelector('.td-settings button')?.textContent)
        .toBe(t('client.remoteDesktop.repairAccessibilityPermission.2506de'));
    }
  } finally {
    await act(async () => { setLanguage(original); });
  }
  call.mockResolvedValueOnce(access).mockResolvedValueOnce(grants);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(call.mock.calls.map(([command]) => command)).toEqual([
    'remote_desktop_permissions', 'remote_desktop_system_permissions',
    'remote_desktop_permissions', 'remote_desktop_system_permissions',
  ]);
});

it('does not ask for additional Mac permissions when host control is disabled', async () => {
  call.mockResolvedValueOnce({ ...access, control: false });
  await open('macOS');
  expect(call).toHaveBeenCalledOnce();
  expect(container.textContent).toContain(t('client.tabletDisplay.denied'));
});

it('keeps the Windows service requirement separate from macOS permissions', async () => {
  call.mockResolvedValueOnce(access).mockResolvedValueOnce({ supported: true, running: false });
  await open('Win32');
  expect(call.mock.calls.at(-1)).toEqual(['remote_desktop_service_status']);
  expect(container.textContent).toContain(t('client.tabletDisplay.service'));
});

it('does not present a Linux machine as a source', async () => {
  await open('linux');
  expect(overview).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
  expect(container.textContent).toContain(t('client.tabletDisplay.noPc'));
});

function macHost(permissions = grants) {
  vi.useFakeTimers();
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => computed(element));
  call.mockImplementation(async (command: string) => {
    if (command === 'remote_desktop_permissions') return access;
    if (command === 'remote_desktop_system_permissions') return permissions;
    if (command === 'remote_desktop_repair_system_permission') return { settingsOpened: true };
    if (command === 'remote_desktop_service_status') return { supported: false };
    return '';
  });
}

const repairCalls = () => call.mock.calls.filter(([name]) => name === 'remote_desktop_repair_system_permission');
const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('opens the accessibility confirmation under StrictMode and makes cancelling harmless', async () => {
  macHost({ ...grants, accessibility: false });
  await open('macos', false, true);
  await click('.td-settings button');
  expect(document.querySelector('.ant-popconfirm')?.textContent)
    .toContain(t('client.remoteDesktop.repairAccessibilityPermission'));
  expect(repairCalls()).toEqual([]);
  await click('.ant-popconfirm-buttons .ant-btn-default');
  await tick(500);
  expect(repairCalls()).toEqual([]);
});

it('opens the recording repair directly for a late denial even when the preflight passed', async () => {
  macHost();
  overview.mockResolvedValueOnce({ state: 'connecting' })
    .mockResolvedValue({ state: 'ended', error: 'client.tabletDisplay.macPermissions' });
  await open('darwin', true);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await tick(1700);
  expect(container.querySelector('.td-error [role="alert"]')?.textContent)
    .toBe(t('client.remoteDesktop.enableScreenRecordingInRemoteSettingsOnYourMacThen'));
  expect(container.textContent).not.toContain(t('client.tabletDisplay.modeError'));
  await click('.td-error button');
  expect(document.querySelector('.ant-popconfirm')?.textContent)
    .toContain(t('client.remoteDesktop.repairScreenRecordingPermission'));
  expect(repairCalls()).toEqual([]);
  await click('.ant-popconfirm-buttons .ant-btn-primary');
  expect(repairCalls()).toEqual([['remote_desktop_repair_system_permission', { permission: 'screenRecording' }]]);
  expect(document.body.textContent).toContain(t('client.remoteDesktop.restartAfterAllowingAccess'));
});

it('does not offer another reset when the Mac is already awaiting a restart', async () => {
  macHost();
  call.mockResolvedValueOnce(access).mockResolvedValueOnce({ ...grants, restartRequired: ['screenRecording'] });
  await open('macos');
  expect(container.querySelector('.td-settings [role="alert"]')?.textContent)
    .toBe(t('client.remoteDesktop.allowAccessAgainThenRestartTheApp'));
  expect(container.querySelector('.td-settings button')).toBeNull();
  await click('.td-open-settings');
  expect(document.querySelector('.ant-popconfirm')).toBeNull();
  expect(repairCalls()).toEqual([]);
});

it('clears the failure on regrant instead of proposing a reset of an unrelated permission', async () => {
  const permissions = { ...grants, accessibility: false };
  macHost(permissions);
  overview.mockResolvedValue({ state: 'ended', error: 'client.tabletDisplay.macPermissions' });
  await open('macos', true);
  expect(container.querySelector('.td-error button')?.textContent)
    .toBe(t('client.remoteDesktop.repairAccessibilityPermission.2506de'));
  permissions.accessibility = true;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await tick(6100);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(repairCalls()).toEqual([]);
  expect(connect).not.toHaveBeenCalled();
});

it.each(['macPermissions', 'modeError'])('keeps immediate %s failures distinct', async reason => {
  macHost();
  connect.mockRejectedValueOnce(new Error('client.tabletDisplay.' + reason));
  await open('macos', true);
  await tick(150);
  await click('.td-start');
  const message = container.querySelector('.td-error')?.textContent;
  if (reason === 'modeError') {
    expect(message).toContain(t('client.tabletDisplay.modeError'));
    expect(container.querySelectorAll('.td-error button')).toHaveLength(1);
  } else {
    expect(message).toContain(t('client.remoteDesktop.repairScreenRecordingPermission.4b032f'));
  }
  expect(repairCalls()).toEqual([]);
});
