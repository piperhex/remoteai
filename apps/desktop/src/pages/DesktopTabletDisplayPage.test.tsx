// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { getLanguage, setLanguage, t } from '../../../../shared/localization/browserClient';
import DesktopTabletDisplayPage from './DesktopTabletDisplayPage';

const { call, overview } = vi.hoisted(() => ({
  call: vi.fn(),
  overview: vi.fn(async () => ({ state: 'ended' })),
}));

vi.mock('../api/backend', () => ({ invoke: call }));
vi.mock('../../../../shared/platform/localBackend', () => ({ isDesktopApp: true }));
vi.mock('../remoteDesktop/tabletHost', () => ({ localTablet: { overview } }));
vi.mock('./settings/RemoteDesktopSettingsModal', () => ({ RemoteDesktopSettingsModal: () => null }));
vi.mock('./codexGui/remote/desktopChatConnection', () => ({ desktopChatConnection: vi.fn() }));

const access = { enabled: true, control: true };
const grants = { screenRecording: true, accessibility: true };
const container = document.createElement('div');
let root: ReturnType<typeof createRoot> | undefined;

async function open(platform: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const localDevice = { deviceId: 'source', name: 'Studio', platform, online: true };
  const computers = {
    identity: null, localDevice, devices: [localDevice], current: localDevice,
    authenticated: true, loading: false, error: '', refresh: vi.fn(), choose: vi.fn(), login: vi.fn(),
  };
  root = createRoot(container);
  await act(async () => root!.render(<DesktopTabletDisplayPage computers={computers} onBack={vi.fn()} />));
}

afterEach(async () => {
  await act(async () => root?.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('uses the Mac directly and rechecks grants after returning from System Settings', async () => {
  call.mockResolvedValueOnce(access).mockResolvedValueOnce({ ...grants, accessibility: false });
  await open('darwin');
  expect(overview).toHaveBeenCalledOnce();
  expect(container.querySelectorAll('.td-devices label')).toHaveLength(1);
  expect(container.textContent).toContain(t('client.tabletDisplay.macPermissions'));
  const original = getLanguage();
  try {
    for (const language of ['zh', 'en', 'ja', 'ru'] as const) {
      await act(async () => { setLanguage(language); });
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(t('client.tabletDisplay.macPermissions'));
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
