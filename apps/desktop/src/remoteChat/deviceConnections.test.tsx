// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatConnections, DeviceConnections, useDeviceConnections, useDeviceLinks, useRemoteDeviceConnection }
  from '../../../../shared/remote-chat/deviceConnections';
import type { ConnectionMode } from '../../../../shared/remote-chat/protocol';
import { useChatTarget } from '../../../../shared/remote-chat/useChatTarget';
import { useDeviceMenuItems } from '../../../../shared/remote-chat/useDeviceMenu';
import { useSshHosts, type SshHost } from '../../../../shared/terminal/workspace/useSshHosts';

const pc = { deviceId: 'host', name: 'PC', platform: 'windows', online: true };
const phone = { ...pc, deviceId: 'phone', platform: 'android' };
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('publishes only direct and relay sessions, clearing old actions on a change or unmount', async () => {
  const links = new DeviceConnections();
  let linkFor: ReturnType<typeof useDeviceLinks>;
  function Session({ mode, disconnect }: { mode: ConnectionMode; disconnect: () => void }) {
    const target = useChatTarget(true, phone, pc.deviceId);
    useRemoteDeviceConnection({ hostId: pc.deviceId, mode, target, disconnect, chooseHost: vi.fn() });
    linkFor = useDeviceLinks();
    return null;
  }
  const first = vi.fn();
  const second = vi.fn();
  const render = (mode: ConnectionMode, disconnect = first) => act(async () => root.render(
    <ChatConnections.Provider value={links}><Session mode={mode} disconnect={disconnect} /></ChatConnections.Provider>,
  ));
  await render('connecting');
  expect(linkFor!(pc).connected).toBe(false);
  await render('direct');
  expect(linkFor!(pc).connected).toBe(true);
  expect(linkFor!(phone).connected).toBe(true);
  expect(linkFor!({ ...phone, online: false }).connected).toBe(false);
  await render('relay', second);
  linkFor!(pc).disconnect();
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledOnce();
  await render('offline');
  expect(links.snapshot().size).toBe(0);
  await render('relay');
  await act(async () => root.render(null));
  links.disconnect(pc.deviceId);
  expect(first).not.toHaveBeenCalled();
  expect(links.snapshot().size).toBe(0);
});

it('keeps a linked phone visible in the ordinary PC chat until it is explicitly detached', async () => {
  const links = new DeviceConnections();
  const chooseHost = vi.fn();
  const disconnect = vi.fn();
  const other = { ...phone, deviceId: 'other-phone' };
  let current: string | undefined;
  function Session({ selected, mode }: { selected?: typeof phone; mode: ConnectionMode }) {
    const target = useChatTarget(true, selected, pc.deviceId);
    useRemoteDeviceConnection({ hostId: pc.deviceId, mode, target, disconnect, chooseHost });
    current = target.phone?.deviceId;
    return null;
  }
  const render = (selected?: typeof phone, mode: ConnectionMode = 'direct') => act(async () => root.render(
    <ChatConnections.Provider value={links}><Session selected={selected} mode={mode} /></ChatConnections.Provider>,
  ));
  await render(other, 'connecting');
  await render({ ...other, online: false });
  await render();
  expect(links.snapshot()).toEqual(new Set([pc.deviceId]));
  await render(phone);
  await render(undefined, 'connecting');
  expect(links.snapshot().size).toBe(0);
  await render(undefined, 'relay');
  expect(current).toBeUndefined();
  expect(links.snapshot()).toEqual(new Set([pc.deviceId, phone.deviceId]));
  await act(async () => links.disconnect(phone.deviceId));
  expect(links.snapshot()).toEqual(new Set([pc.deviceId]));
  expect(chooseHost).not.toHaveBeenCalled();
  expect(disconnect).not.toHaveBeenCalled();
  await render(undefined, 'offline');
  await render();
  expect(links.snapshot()).toEqual(new Set([pc.deviceId]));
});

it('releases only the detached phone across live and reconnecting PCs, without changing another target', async () => {
  const links = new DeviceConnections();
  const other = { ...phone, deviceId: 'other-phone' };
  const chooseHost = vi.fn();
  function Session({ id, mode, active }: { id: string; mode: ConnectionMode; active?: typeof phone }) {
    const target = useChatTarget(true, active, id);
    useRemoteDeviceConnection({ hostId: id, mode, target, chooseHost });
    return null;
  }
  const render = (mode: ConnectionMode, first?: typeof phone, second?: typeof phone) => act(async () => root.render(
    <ChatConnections.Provider value={links}>
      <Session id="pc" mode={mode} active={first} />
      <Session id="mac" mode="relay" active={second} />
    </ChatConnections.Provider>,
  ));
  await render('direct', phone, phone);
  await render('direct', other);
  expect(links.snapshot()).toEqual(new Set(['pc', 'mac', phone.deviceId, other.deviceId]));
  await render('connecting', other);
  expect(links.snapshot()).toEqual(new Set(['mac', phone.deviceId]));
  await act(async () => links.disconnect(phone.deviceId));
  await render('relay', other);
  expect(links.snapshot()).toEqual(new Set(['pc', 'mac', other.deviceId]));
  expect(chooseHost).not.toHaveBeenCalled();
  await render('offline');
  expect(links.snapshot()).toEqual(new Set(['mac']));
});

it('forgets bindings on operator removal or account change even if the PC has the same ID', async () => {
  let links!: DeviceConnections;
  function Session({ active }: { active?: typeof phone }) {
    const target = useChatTarget(true, active, pc.deviceId);
    useRemoteDeviceConnection({ hostId: pc.deviceId, mode: 'direct', target, chooseHost: vi.fn() });
    return null;
  }
  function Workspace({ account, mounted, active }: { account: string; mounted: boolean; active?: typeof phone }) {
    links = useDeviceConnections(account, [pc]);
    return <ChatConnections.Provider value={links}>{mounted && <Session active={active} />}</ChatConnections.Provider>;
  }
  const render = (account: string, mounted: boolean, active?: typeof phone) => act(async () => root.render(
    <Workspace account={account} mounted={mounted} active={active} />,
  ));
  await render('first', true, phone);
  await render('first', true);
  expect(links.snapshot().has(phone.deviceId)).toBe(true);
  await render('first', false);
  await render('first', true);
  expect(links.snapshot()).toEqual(new Set([pc.deviceId]));
  await render('first', true, phone);
  await render('second', true);
  expect(links.snapshot()).toEqual(new Set([pc.deviceId]));
});

it('preserves order within connected and disconnected groups as phone and computer sessions change', async () => {
  const links = new DeviceConnections();
  const phones = [{ ...phone, deviceId: 'other-phone' }, phone];
  const computers = [pc, { ...pc, deviceId: 'offline', online: false }, { ...pc, deviceId: 'laptop' }];
  let order: string[] = [];
  function Picker({ showLinks }: { showLinks: boolean }) {
    order = useDeviceMenuItems(phones, computers, showLinks).map(item => item.device.deviceId);
    return null;
  }
  const render = (showLinks: boolean) => act(async () => root.render(
    <ChatConnections.Provider value={links}><Picker showLinks={showLinks} /></ChatConnections.Provider>,
  ));
  const original = ['other-phone', 'phone', 'host', 'offline', 'laptop'];
  const release = links.register({ hostId: 'laptop', phoneId: phone.deviceId, detachPhone: vi.fn() });
  links.register({ hostId: 'offline', detachPhone: vi.fn() });
  await render(false);
  expect(order).toEqual(original);
  await render(true);
  expect(order).toEqual(['phone', 'laptop', 'other-phone', 'host', 'offline']);
  await act(async () => { links.register({ hostId: pc.deviceId, detachPhone: vi.fn() }); });
  expect(order).toEqual(['phone', 'host', 'laptop', 'other-phone', 'offline']);
  await act(async () => release());
  expect(order).toEqual(['host', 'other-phone', 'phone', 'offline', 'laptop']);
});

it('detaches a phone from every operator without closing either host or another account', () => {
  const links = new DeviceConnections();
  const local = vi.fn();
  const remote = vi.fn();
  const disconnect = vi.fn();
  const unrelated = vi.fn();
  const remove = links.register({ phoneId: phone.deviceId, detachPhone: local });
  links.register({ hostId: pc.deviceId, phoneId: phone.deviceId, detachPhone: remote, disconnect });
  new DeviceConnections().register({ phoneId: phone.deviceId, detachPhone: unrelated });
  links.disconnect(phone.deviceId);
  expect(local).toHaveBeenCalledOnce();
  expect(remote).toHaveBeenCalledOnce();
  expect(disconnect).not.toHaveBeenCalled();
  expect(unrelated).not.toHaveBeenCalled();
  remove();
  expect(links.snapshot()).toEqual(new Set([pc.deviceId]));
});

it('publishes the phone only while at least one bound operator is online and connected', () => {
  const links = new DeviceConnections();
  const second = { ...pc, deviceId: 'second' };
  const third = { ...pc, deviceId: 'unrelated' };
  const binding = { phoneId: phone.deviceId, detachPhone: vi.fn() };
  const closeFirst = links.register({ hostId: pc.deviceId, ...binding });
  const closeSecond = links.register({ hostId: second.deviceId, ...binding });
  links.register({ hostId: third.deviceId, detachPhone: vi.fn() });
  links.updateDevices([pc, second, third]);
  closeFirst();
  expect(links.snapshot().has(phone.deviceId)).toBe(true);
  links.updateDevices([pc, { ...second, online: false }, third]);
  expect(links.snapshot()).toEqual(new Set([third.deviceId]));
  links.updateDevices([pc, second, third]);
  expect(links.snapshot().has(phone.deviceId)).toBe(true);
  closeSecond();
  expect(links.snapshot()).toEqual(new Set([third.deviceId]));
});

it('keeps draft scopes on manual reconnect and releases them on device removal or account change', async () => {
  const sessions: object[] = [];
  function Session() {
    const { drafts } = useChatTarget(true, phone, pc.deviceId);
    sessions.push(drafts);
    return null;
  }
  function Workspace({ account, connected, available }: { account: string; connected: boolean; available: boolean }) {
    const links = useDeviceConnections(account, available ? [pc] : []);
    return <ChatConnections.Provider value={links}>{connected && <Session key={account} />}</ChatConnections.Provider>;
  }
  const render = (connected: boolean, available = true, account = 'first') => act(async () => {
    root.render(<Workspace account={account} connected={connected} available={available} />);
  });
  await render(true);
  await render(false);
  await render(true);
  expect(sessions.at(-1)).toBe(sessions[0]);
  await render(false, false);
  await render(true);
  expect(sessions.at(-1)).not.toBe(sessions[0]);
  const current = sessions.at(-1);
  await render(true, true, 'second');
  expect(sessions.at(-1)).not.toBe(current);
});

it('consumes SSH requests after mounting so a disconnected host stays closed until requested again', async () => {
  let hosts!: ReturnType<typeof useSshHosts>;
  function Workspace() { hosts = useSshHosts('account'); return null; }
  const id = pc.deviceId;
  await act(async () => root.render(<Workspace />));
  await act(async () => hosts.request(id));
  expect(hosts.requestedId).toBe(id);
  await act(async () => hosts.report(id, { deviceId: id, ready: false } as SshHost));
  expect(hosts.requestedId).toBeUndefined();
  await act(async () => hosts.request(id));
  await act(async () => hosts.report(id));
  expect(hosts.requestedId).toBeUndefined();
  await act(async () => hosts.request(id));
  expect(hosts.requestedId).toBe(id);
});
