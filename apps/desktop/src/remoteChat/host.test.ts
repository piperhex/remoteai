// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConnectionMode, RpcRequest } from '../../../../shared/remote-chat/protocol';
import { ChatHost } from './host';
import { mobileConnection } from './mobileConnection';
import { DEFAULT_CHAT_POLICY, getChatPolicy, setChatPolicy } from '../../../../shared/remote-chat/policy';
import type { HostTransportEvent } from './nativeTransport';
import { assistanceStore } from '../remoteAssistance/store';
import { GUI_ACCOUNTS_EVENT, GUI_ACCOUNT_SELECTION_EVENT } from '../../../../shared/remote-chat/guiAccounts';
import { CHAT_PROTOCOL_VERSION } from '../../../../shared/remote-chat/handshake';
import { TOOL_EVENT, TOOL_UNWATCH, TOOL_WATCH } from '../../../../shared/remote-chat/toolUpdates';
import { guiApi } from '../../../../shared/conversation/api';
import type { GuiEvent } from '../../../../shared/conversation/types';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => false }));
const links = vi.hoisted(() => new Map<string, {
  mode: (mode: ConnectionMode) => void; close: () => void;
  message: (request: RpcRequest) => void; send: (value: unknown) => Promise<void>;
}>());
const native = vi.hoisted(() => ({ receive: undefined as ((event: HostTransportEvent) => void) | undefined,
  balanceChanged: undefined as (() => void) | undefined,
  accountChanged: undefined as (() => void) | undefined, release: vi.fn(), execute: vi.fn(),
  desktopRequest: vi.fn(), readSubscription: vi.fn() }));
vi.mock('./guiAccountBalances', () => ({ guiAccountBalances: { subscribe: (changed: () => void) => {
  native.balanceChanged = changed; return vi.fn();
} } }));
vi.mock('./nativeTransport', () => ({ NativeChatTransport: class {
  ready = true; bufferedAmount = 0;
  constructor(receive: (event: HostTransportEvent) => void) { native.receive = receive; }
  send = vi.fn(); forgetSession = vi.fn(); reconnect = vi.fn(); close = vi.fn();
} }));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { subscribe: vi.fn(async () => vi.fn()) } }));
vi.mock('../../../../shared/conversation/webEvents', () => ({ subscribeGuiEvent: vi.fn(async (_event, callback) => {
  native.accountChanged = callback; return vi.fn();
}) }));
vi.mock('./operations', () => ({ ChatOperations: class {
  directorySessions = new Map(); cliDirectorySessions = new Map();
  views = { event: (_session: string, event: GuiEvent) => event };
  prepareEvent = (event: GuiEvent) => event;
  attachMappingStreams = vi.fn();
  release = native.release; execute = native.execute;
  desktop = { register: vi.fn(), diagnose: vi.fn(), nativeMedia: vi.fn(), request: native.desktopRequest };
  readSubscription = native.readSubscription;
} }));
vi.mock('../../../../shared/remote-chat/link', () => ({ ChatLink: class {
  private closed = false;
  readonly connectionMode = 'relay';
  send = vi.fn(async (_value: unknown) => {});
  constructor(private options: {
    sessionId: string; mode: (mode: ConnectionMode) => void; message: (request: RpcRequest) => void;
  }) {
    links.set(options.sessionId, { mode: options.mode, close: () => this.close(),
      message: options.message, send: this.send });
  }
  enableRelay() { this.options.mode('relay'); }
  setRelayAvailable(available: boolean) { if (!available) this.close(); }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.options.mode('offline');
  }
} }));

let host: ChatHost;
const message = async (data: object) => {
  native.receive!({ type: 'message', generation: 1, data: JSON.stringify(data) });
  await new Promise(resolve => setTimeout(resolve, 0));
};

beforeEach(() => {
  native.release.mockClear(); native.execute.mockReset(); invoke.mockReset(); assistanceStore.reset(false);
  native.desktopRequest.mockReset(); native.readSubscription.mockReset();
  links.clear();
  mobileConnection.setConnected(false);
  host = new ChatHost(mobileConnection.setConnected);
});
afterEach(() => {
  host.close(); assistanceStore.reset(false); setChatPolicy(DEFAULT_CHAT_POLICY); vi.unstubAllGlobals();
});

it('reconciles on registration and invitation changes, then waits for a new registration on disconnect', async () => {
  const invalidate = vi.spyOn(assistanceStore, 'invalidate');
  try {
    await message({ type: 'registered', assistanceEvents: true });
    await message({ type: 'assistance-changed' });
    expect(invalidate).toHaveBeenCalledTimes(2);
    native.receive!({ type: 'disconnected', generation: 2 });
    native.receive!({ type: 'message', generation: 3, data: JSON.stringify({ type: 'registered' }) });
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(3));
  } finally { invalidate.mockRestore(); }
});

it('accepts configuration from the coordinator before pairing and while a direct session is active', async () => {
  const policy = { ...DEFAULT_CHAT_POLICY, threadPageSize: 6 };
  await message({ type: 'chat-policy', policy });
  expect(getChatPolicy().threadPageSize).toBe(6);
  await receive('peer-open', 'phone');
  links.get('phone')!.mode('direct');
  await message({ type: 'chat-policy', policy: { ...policy, threadPageSize: 9 } });
  expect(getChatPolicy().threadPageSize).toBe(9);
  expect(mobileConnection.getSnapshot()).toBe(true);
});

async function receive(type: string, sessionId: string) {
  await message({ type, sessionId, publicKey: 'test', iceServers: [] });
  await Promise.resolve();
}

it('forwards setup progress and completion to connected viewers without a thread selection', async () => {
  await receive('peer-open', 'viewer');
  const send = vi.mocked(links.get('viewer')!.send);
  send.mockClear();
  const progress: GuiEvent = { method: 'computerUse/setup', params: { computerUseSetup: 'installing',
    computerUseProgress: { phase: 'downloading', downloaded: 7, total: 10 } } };
  const ready: GuiEvent = { method: 'computerUse/setup', params: { computerUseSetup: 'ready' } };
  const [notify, transport] = vi.mocked(guiApi.subscribe).mock.lastCall!;
  expect(transport).toBe(true);
  notify(progress);
  notify(ready);
  expect(send.mock.calls).toEqual([[{ kind: 'event', event: progress }], [{ kind: 'event', event: ready }]]);
});

it('distinguishes balance refreshes from account switches while keeping account pickers updated', async () => {
  await receive('peer-open', 'phone');
  const send = vi.mocked(links.get('phone')!.send);
  send.mockClear();
  native.balanceChanged!();
  expect(send.mock.calls).toEqual([[{ kind: 'event', event: { method: GUI_ACCOUNTS_EVENT, params: {} } }]]);
  send.mockClear();
  native.accountChanged!();
  expect(send.mock.calls).toEqual([
    [{ kind: 'event', event: { method: GUI_ACCOUNT_SELECTION_EVENT, params: {} } }],
    [{ kind: 'event', event: { method: GUI_ACCOUNTS_EVENT, params: {} } }],
  ]);
});

it('accepts more than four admitted sessions and keeps them when the policy limit decreases', async () => {
  await message({ type: 'chat-policy', policy: { ...DEFAULT_CHAT_POLICY, chatSessionLimit: 8 } });
  for (let index = 0; index < 8; index++) {
    await receive('peer-open', `phone-${index}`);
    links.get(`phone-${index}`)!.mode('direct');
  }
  expect(links.size).toBe(8);
  await message({ type: 'chat-policy', policy: { ...DEFAULT_CHAT_POLICY, chatSessionLimit: 1 } });
  expect(mobileConnection.getSnapshot()).toBe(true);
  for (let index = 0; index < 7; index++) await receive('peer-close', `phone-${index}`);
  expect(mobileConnection.getSnapshot()).toBe(true);
  await receive('peer-close', 'phone-7');
  expect(mobileConnection.getSnapshot()).toBe(false);
});

it('sends only requested replies on a tool connection and keeps ordinary GUI subscribers current', async () => {
  await receive('peer-open', 'tools');
  await receive('peer-open', 'gui');
  const tool = links.get('tools')!;
  const result = { kind: 'response', id: 'probe', data: { conversationToolsV1: true } };
  native.execute.mockResolvedValue(result);
  tool.message({ kind: 'request', id: 'probe', method: 'connect',
    body: { protocolVersion: CHAT_PROTOCOL_VERSION, conversationToolsOnly: true } });
  native.accountChanged!();
  const approval = { id: 12, method: 'item/commandExecution/requestApproval',
    params: { threadId: 'unrelated', turnId: 'turn', itemId: 'item' } };
  vi.mocked(guiApi.subscribe).mock.lastCall![0](approval);
  await vi.waitFor(() => expect(tool.send).toHaveBeenCalledWith(result));
  expect(tool.send).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'event' }));
  expect(links.get('gui')!.send).toHaveBeenCalledWith({ kind: 'event', event: approval });

  await receive('peer-close', 'tools');
  await receive('peer-open', 'tools');
  native.accountChanged!();
  expect(links.get('tools')!.send).toHaveBeenCalledWith(expect.objectContaining({ kind: 'event' }));
});

it('stays disconnected until transport is ready and follows reconnects and peer closure', async () => {
  expect(mobileConnection.getSnapshot()).toBe(false);
  await receive('peer-open', 'phone');
  expect(mobileConnection.getSnapshot()).toBe(false);
  links.get('phone')!.mode('direct');
  expect(mobileConnection.getSnapshot()).toBe(true);
  links.get('phone')!.mode('connecting');
  expect(mobileConnection.getSnapshot()).toBe(false);
  await receive('relay-ready', 'phone');
  expect(mobileConnection.getSnapshot()).toBe(true);
  await receive('peer-close', 'phone');
  expect(mobileConnection.getSnapshot()).toBe(false);
  expect(native.release).toHaveBeenCalledWith('phone');
});

it('stays connected until the last phone disconnects and resets when the host closes', async () => {
  await receive('peer-open', 'first');
  await receive('peer-open', 'second');
  links.get('first')!.mode('direct');
  await receive('relay-ready', 'second');
  await receive('peer-close', 'first');
  expect(mobileConnection.getSnapshot()).toBe(true);
  native.receive!({ type: 'disconnected', generation: 2 });
  expect(mobileConnection.getSnapshot()).toBe(false);
  links.get('second')!.mode('direct');
  expect(mobileConnection.getSnapshot()).toBe(false);
});

it('keeps owner and helper ICE events separate and drops pending helper reads when consent ends', async () => {
  assistanceStore.reset(true);
  const invitation = 'desktop-watch-invitation';
  invoke.mockResolvedValueOnce({ currentDeviceId: 'host', requests: [{ id: invitation, hostDeviceId: 'host',
    state: 'accepted', expiresAt: '2099-01-01T00:00:00Z' }] });
  await assistanceStore.refresh();
  await message({ type: 'peer-open', sessionId: 'helper', assistanceId: invitation, publicKey: 'test' });
  await receive('peer-open', 'owner');
  const helper = links.get('helper')!, owner = links.get('owner')!;
  const ice = { operation: 'remoteDesktop', action: 'iceCandidates', id: 'view', directUpgrade: { generation: 1 } };
  const request = (id: string, body: unknown): RpcRequest => ({ kind: 'request', id, method: 'request', body });
  const start = (watchId: string, input: unknown = ice) => request(watchId, { operation: TOOL_WATCH, watchId, input });
  const cancel = (watchId: string) => request('cancel-' + watchId, { operation: TOOL_UNWATCH, watchId });
  const data = (candidate: string) => ({ candidates: [{ candidate }] });
  const event = (candidate: string) => ({
    kind: 'event', event: { method: TOOL_EVENT, params: { watchId: 'same', data: data(candidate) } },
  });
  const signal = { ...ice, action: 'signal', candidates: [], directUpgrade: { generation: 1, action: 'signal' } };
  native.desktopRequest.mockResolvedValue(data('helper'));
  native.readSubscription.mockResolvedValue(data('owner'));
  owner.message(start('same'));
  helper.message(start('same'));
  await Promise.resolve();
  expect(native.desktopRequest).toHaveBeenCalledExactlyOnceWith(signal, 'helper');
  expect(native.readSubscription).toHaveBeenCalledExactlyOnceWith(signal, 'relay', 'owner', 'owner', undefined);
  expect(helper.send).toHaveBeenCalledWith(event('helper'));
  expect(helper.send).not.toHaveBeenCalledWith(event('owner'));
  expect(owner.send).toHaveBeenCalledWith(event('owner'));
  expect(owner.send).not.toHaveBeenCalledWith(event('helper'));
  helper.message(cancel('same'));
  expect(helper.send).toHaveBeenCalledWith({ kind: 'response', id: 'cancel-same', data: { watching: false } });
  helper.message(request('already-cancelled', { operation: TOOL_UNWATCH, watchId: 'same' }));
  helper.message(start('terminal', { operation: 'guiTerminalRead', id: 'private', cursor: 0 }));
  for (const id of ['already-cancelled', 'terminal']) {
    expect(helper.send).toHaveBeenCalledWith(expect.objectContaining({ id, error: expect.any(String) }));
  }
  let finish!: (value: unknown) => void;
  native.desktopRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  helper.message(start('pending'));
  invoke.mockRejectedValueOnce('offline');
  await assistanceStore.respond(invitation, 'end');
  expect(native.release).toHaveBeenCalledWith('helper');
  vi.mocked(helper.send).mockClear();
  finish(data('late'));
  helper.message(start('late'));
  await Promise.resolve();
  expect(helper.send).not.toHaveBeenCalled();
  expect(native.desktopRequest).toHaveBeenCalledTimes(2);
  expect(native.execute).not.toHaveBeenCalled();
  owner.message(cancel('same'));
  expect(owner.send).toHaveBeenCalledWith({ kind: 'response', id: 'cancel-same', data: { watching: false } });
});

it('restricts assistance RPC and broadcasts and ignores late requests after local cancellation', async () => {
  assistanceStore.reset(true);
  invoke.mockResolvedValueOnce({ currentDeviceId: 'host', requests: [{ id: 'host-test-invitation',
    hostDeviceId: 'host', state: 'accepted', expiresAt: '2099-01-01T00:00:00Z' }] });
  await assistanceStore.refresh();
  await message({ type: 'peer-open', sessionId: 'helper', assistanceId: 'host-test-invitation', publicKey: 'test' });
  await receive('peer-open', 'owner');
  const helper = links.get('helper')!;
  const request: RpcRequest = { kind: 'request', id: 'rpc', method: 'request', body: { operation: 'list' } };
  helper.message(request);
  expect(native.execute).not.toHaveBeenCalled();
  expect(helper.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'rpc', error: expect.any(String) }));
  native.execute.mockResolvedValueOnce({ kind: 'response', id: 'rpc', data: {} });
  helper.message({ ...request, body: { operation: 'remoteDesktop', action: 'open' } });
  await Promise.resolve();
  expect(native.execute).toHaveBeenCalledOnce();
  native.accountChanged!();
  expect(links.get('owner')!.send).toHaveBeenCalledWith(expect.objectContaining({ kind: 'event' }));
  expect(helper.send).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'event' }));
  invoke.mockRejectedValueOnce('offline');
  await assistanceStore.respond('host-test-invitation', 'end');
  expect(native.release).toHaveBeenCalledWith('helper');
  native.execute.mockClear();
  helper.message(request);
  expect(native.execute).not.toHaveBeenCalled();
});
