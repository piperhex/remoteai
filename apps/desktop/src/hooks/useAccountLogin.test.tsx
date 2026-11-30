// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Translate } from '../i18n';
import { useAccountManager } from './useAccountManager';

const runtime = vi.hoisted(() => ({ desktop: false, backend: true }));
const calls = vi.hoisted(() => ({ login: vi.fn(), web: vi.fn(), load: vi.fn(), events: vi.fn() }));
vi.mock('../api/backend', () => ({
  get isDesktopApp() { return runtime.desktop; }, get hasLocalBackend() { return runtime.backend; },
  beginLogin: calls.login, beginWebSessionLogin: calls.web,
  subscribeToBackendEvents: calls.events, subscribeToProviderEvents: () => () => undefined,
}));
vi.mock('./useAccountDashboard', () => ({ useAccountDashboard: () => ({
  accounts: [], setAccounts: vi.fn(), info: null, loading: false, read: calls.load, reload: calls.load,
}) }));
vi.mock('../../../../shared/localization/uiText', () => ({ uiText: (key: string) => key }));
const notify = vi.fn();
const t: Translate = key => key;
let root: Root;
let actions: ReturnType<typeof useAccountManager>;
function Fixture() { actions = useAccountManager(notify, t); return null; }

beforeEach(async () => {
  vi.clearAllMocks();
  runtime.desktop = false; runtime.backend = true;
  calls.login.mockResolvedValue({}); calls.web.mockResolvedValue(undefined);
  calls.events.mockReturnValue(() => undefined);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Fixture />));
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it('starts both login methods on the host and explains where to complete sign-in', async () => {
  await actions.startLogin(false, true);
  expect(calls.login).toHaveBeenCalledExactlyOnceWith(false, true);
  expect(notify.mock.calls.map(([value]) => value)).toEqual([
    'client.desktopMisc.openingClientLogin', 'client.desktopMisc.clientLoginOpened',
  ]);
  notify.mockClear();
  await actions.startWebSessionLogin();
  expect(calls.web).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenLastCalledWith('client.desktopMisc.clientLoginOpened');
});

it('reports a failed launch without showing success', async () => {
  calls.login.mockRejectedValue(new Error('fixture launch failed'));
  await actions.startLogin(true);
  expect(notify).toHaveBeenLastCalledWith('fixture launch failed');
  expect(notify).not.toHaveBeenCalledWith('client.desktopMisc.clientLoginOpened');
});

it('keeps native login feedback and preview-only behavior', async () => {
  runtime.desktop = true;
  await actions.startLogin(true);
  expect(notify).toHaveBeenLastCalledWith('toast.embeddedOpened');
  await actions.startWebSessionLogin();
  expect(notify).toHaveBeenLastCalledWith('toast.webSessionOpened');
  runtime.desktop = false; runtime.backend = false;
  calls.login.mockClear(); calls.web.mockClear();
  await actions.startLogin(false);
  await actions.startWebSessionLogin();
  expect(calls.login).not.toHaveBeenCalled(); expect(calls.web).not.toHaveBeenCalled();
  expect(notify).toHaveBeenLastCalledWith('toast.previewLogin');
});

it('reloads hosted accounts when the client reports successful login', async () => {
  calls.load.mockClear();
  const status = calls.events.mock.calls[0][1];
  await act(async () => status({ ok: true, message: 'complete', accountId: 'fixture-account' }));
  expect(calls.load).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledWith('complete');
});
