// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAndroidHost } from '../../../../../shared/android-display/useAndroidHost';

const office = { deviceId: 'one', name: 'Office', platform: 'windows', online: true };
const home = { deviceId: 'two', name: 'Home', platform: 'macos', online: true };
const desktop = { owner: 'user', devices: [office, home], active: true, allowLocal: true };
type Options = Parameters<typeof useAndroidHost>[0];

function mount(options: Partial<Options> = {}) {
  const root = createRoot(document.createElement('div'));
  let current!: ReturnType<typeof useAndroidHost>;
  function Probe(props: Options) {
    current = useAndroidHost(props);
    return null;
  }
  const render = (changes: Partial<Options> = {}) => {
    act(() => root.render(<Probe {...desktop} {...options} {...changes} />));
    return current;
  };
  render();
  return { render, get host() { return current; }, close: () => act(() => root.unmount()) };
}

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('restores only the requested computer for this account, including an explicit return to local', () => {
  const view = mount();
  expect(view.host.hostId).toBeUndefined();
  act(() => view.host.chooseComputer(home.deviceId));
  expect(localStorage.getItem('remoteai.android-display.host.user')).toBe(home.deviceId);
  expect(view.render({ active: false }).requestedId).toBeUndefined();
  expect(view.render({ owner: 'other' }).hostId).toBeUndefined();
  act(() => view.host.chooseComputer(office.deviceId));
  expect(view.render().requestedId).toBe(home.deviceId);
  view.close();
  const next = mount({ devices: [] });
  expect(next.host.hostId).toBe(home.deviceId);
  expect(next.host.requestedId).toBeUndefined();
  expect(next.render({ devices: desktop.devices }).requestedId).toBe(home.deviceId);
  act(() => next.host.chooseLocal?.());
  next.close();
  const local = mount();
  expect(local.host.hostId).toBeUndefined();
  expect(local.render({ owner: 'other' }).requestedId).toBe(office.deviceId);
  local.close();
});

it('keeps a Web choice through missing, offline and renamed hosts without sending requests to another host', () => {
  const web = { allowLocal: false };
  const view = mount(web);
  expect(view.host.chooseLocal).toBeUndefined();
  expect(view.host.requestedId).toBe(office.deviceId);
  act(() => view.host.chooseComputer(home.deviceId));
  view.close();
  const next = mount({ ...web, devices: [office] });
  expect(next.host.hostId).toBe(home.deviceId);
  expect(next.host.requestedId).toBeUndefined();
  const offline = { ...home, online: false };
  expect(next.render({ devices: [office, offline] }).device).toEqual(offline);
  expect(next.host.requestedId).toBeUndefined();
  act(() => next.host.chooseComputer('removed'));
  expect(next.render({ devices: [office, { ...home, name: 'Renamed' }] }).device?.name).toBe('Renamed');
  expect(next.host.requestedId).toBe(home.deviceId);
  next.close();
});

it('restores the host of a returning detached window without depending on browser storage', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  const view = mount();
  act(() => view.host.chooseComputer(home.deviceId));
  const restore = view.host.restore;
  act(() => view.host.chooseLocal?.());
  expect(view.host.hostId).toBeUndefined();
  act(() => restore());
  expect(view.render({ active: false }).hostId).toBe(home.deviceId);
  expect(view.render().requestedId).toBe(home.deviceId);
  view.close();
});
