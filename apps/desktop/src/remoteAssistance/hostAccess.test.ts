import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AssistanceHostAccess } from './hostAccess';
import { assistanceStore } from './store';
import type { RpcRequest } from '../../../../shared/remote-chat/protocol';
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
let access: AssistanceHostAccess;
const drop = vi.fn();
beforeEach(async () => {
  invoke.mockReset(); drop.mockReset(); assistanceStore.reset(true);
  invoke.mockResolvedValue({ currentDeviceId: 'host', identity: { userId: 'owner', baseUrl: 'https://test' },
    requests: [{ id: 'invitation', hostDeviceId: 'host', state: 'accepted', expiresAt: '2099-01-01T00:00:00Z' }] });
  await assistanceStore.refresh();
  access = new AssistanceHostAccess(drop);
});
afterEach(() => { access.close(); assistanceStore.reset(false); });

it('requires local consent and keeps cross-account sessions separate from normal owner access', () => {
  expect(access.admit('unknown', 'uninvited')).toBe(false);
  expect(access.admit('bad', null)).toBe(false);
  expect(access.admit('owner', undefined)).toBe(true);
  expect(access.admit('helper', 'invitation')).toBe(true);
  expect(access.restricted('helper')).toBe(true);
  expect(access.restricted('owner')).toBe(false);
});

it('blocks chat, terminals, file downloads, approvals and privacy mode for assistance sessions', () => {
  access.admit('helper', 'invitation');
  const base: RpcRequest = { kind: 'request', id: 'rpc', method: 'request', body: {} };
  for (const operation of ['list', 'read', 'send', 'guiTerminalOpen', 'downloadOpen', 'fileBulk', 'guiAccountsRead',
    'guiPortList', 'guiPortProcessEnd', 'guiAndroidDisplayV1', 'remoteCuaTool', 'stageAgentCommandV1',
    'readAgentCommandV1']) {
    expect(access.denied('helper', { ...base, body: { operation } })?.error).toBeTruthy();
  }
  expect(access.denied('helper', { ...base, method: 'connect' })?.error).toBeTruthy();
  const control = { ...base, body: { operation: 'guiConversationTool', params: {
    name: 'gui_create_conversation', arguments: { requestId: 'r', message: 'hello' },
  } } };
  expect(access.denied('helper', control)?.error).toBeTruthy();
  expect(access.denied('owner', control)).toBeUndefined();
  expect(access.denied('helper', { ...base, method: 'respond' })?.error).toBeTruthy();
  expect(access.denied('helper', { ...base, body: { operation: 'remoteDesktop', action: 'privacy' } })?.error)
    .toBeTruthy();
  for (const action of ['tabletV1', 'extendV1']) {
    const request = { ...base, body: { operation: 'remoteDesktop', action } };
    expect(access.denied('helper', request)?.error).toBeTruthy();
    expect(access.denied('owner', request)).toBeUndefined();
  }
  expect(access.denied('helper', { ...base, body: { operation: 'remoteDesktop', action: 'open' } })).toBeUndefined();
  expect(access.denied('owner', { ...base, body: { operation: 'send' } })).toBeUndefined();
});

it('allows only desktop reads and cancellation IDs belonging to this assistance session', () => {
  access.admit('helper', 'invitation');
  const rpc = (body: unknown): RpcRequest => ({ kind: 'request', method: 'request', id: 'r', body });
  const watch = (input: unknown) => rpc({ operation: 'guiToolWatch', watchId: 'one', input });
  const desktop = { operation: 'remoteDesktop', id: 'd' };
  const ice = { ...desktop, action: 'iceCandidates' };
  for (const input of [ice, { ...ice, directUpgrade: { generation: 1 } }, { ...ice, relayStandby: { generation: 1 } },
    { ...desktop, action: 'security', change: {} }, { ...desktop, action: 'inputFocus' },
    { operation: 'remoteDesktop', action: 'permissions' }]) {
    expect(access.denied('helper', watch(input))).toBeUndefined();
  }
  const cancel = rpc({ operation: 'guiToolUnwatch', watchId: 'one' });
  expect(access.denied('helper', cancel, id => id === 'one')).toBeUndefined();
  expect(access.denied('helper', cancel, id => id === 'other')?.error).toBeTruthy();
  for (const input of [{ operation: 'guiTerminalRead' }, { operation: 'guiToolWatch', input: ice },
    { ...desktop, action: 'privacy' }, { ...desktop, action: 'security', change: { muteHost: true } },
    { ...ice, action: 'signal', candidates: [] }, { ...ice, relayStandby: { action: 'promote', generation: 1 } },
    { ...ice, answer: 'write' }, { ...ice, candidates: [] }]) {
    expect(access.denied('helper', watch(input))?.error).toBeTruthy();
  }
});

it('drops assistance immediately on cancellation or logout, including direct connections', async () => {
  access.admit('helper', 'invitation');
  invoke.mockRejectedValueOnce('offline');
  const ending = assistanceStore.respond('invitation', 'end');
  expect(drop).toHaveBeenCalledWith('helper');
  expect(access.denied('helper', { kind: 'request', id: 'r', method: 'request',
    body: { operation: 'guiToolWatch', watchId: 'one',
      input: { operation: 'remoteDesktop', id: 'd', action: 'iceCandidates' } } })?.error).toBeTruthy();
  await ending;
  expect(access.admit('new-helper', 'invitation')).toBe(false);
});
