// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAccountConnection } from '../../../../shared/accounts/useAccountConnection';
import { useAntigravityAccounts, type AntigravityManagement } from '../../../../shared/accounts/useAntigravityAccounts';
import { sample } from '../../../../shared/accounts/testing/antigravityAccount';
import { chatHandshake } from '../../../../shared/remote-chat/handshake';
import { GUI_ACCOUNTS_EVENT } from '../../../../shared/remote-chat/guiAccounts';
import { TOOL_EVENT, TOOL_UNWATCH, TOOL_WATCH } from '../../../../shared/remote-chat/toolUpdates';
import type { ChatConnection, ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import type { DeviceConnectionFactory } from '../../../../shared/remote-chat/client/deviceConnection';

function computer(read: () => Promise<unknown>, connected = false) {
  let events!: ConnectionEvents;
  const stop = vi.fn();
  const request = vi.fn(async (method: string, body: unknown) => {
    if (method === 'connect') return {};
    expect(method).toBe('request');
    expect(body).toEqual({ operation: 'antigravityAccounts', request: { action: 'list' } });
    return read();
  });
  const create = (callbacks: ConnectionEvents) => {
    events = callbacks;
    return { start: callbacks.ready, stop, retryNow() {}, request, capabilitiesKnown: connected,
      setBulkSupport() {} } as unknown as ChatConnection;
  };
  return { create, stop, request, changed: () => events.event({ method: GUI_ACCOUNTS_EVENT, params: {} }) };
}

let manager: AntigravityManagement;
let accounts: ReturnType<typeof useAccountConnection>['controller'];
let root: ReturnType<typeof createRoot>;
function Page({ create, enabled }: { create: DeviceConnectionFactory; enabled: boolean }) {
  const { controller, ready, revision } = useAccountConnection(create, enabled);
  accounts = controller;
  manager = useAntigravityAccounts(controller.antigravityAccounts, ready, revision);
  return null;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('requests only account metadata and ignores late results from the previously selected computer', async () => {
  let finish!: (value: unknown) => void;
  const earlier = computer(() => new Promise(resolve => { finish = resolve; }));
  const next = computer(async () => [{ ...sample, email: 'next@example.test' }], true);
  await act(async () => root.render(<Page create={earlier.create} enabled />));
  expect(earlier.request).toHaveBeenNthCalledWith(1, 'connect', chatHandshake);
  expect(earlier.request).toHaveBeenCalledTimes(2);
  await act(async () => root.render(<Page create={next.create} enabled />));
  expect(earlier.stop).toHaveBeenCalledOnce();
  expect(next.request).toHaveBeenCalledExactlyOnceWith('request', {
    operation: 'antigravityAccounts', request: { action: 'list' },
  });
  expect(manager.accounts[0].email).toBe('next@example.test');
  await act(async () => finish([sample]));
  expect(manager.accounts[0].email).toBe('next@example.test');
});

it('reloads a newly saved login on its own computer and releases the connection when leaving', async () => {
  let saved = false;
  const device = computer(async () => saved ? [sample] : [], true);
  await act(async () => root.render(<Page create={device.create} enabled={false} />));
  expect(device.request).not.toHaveBeenCalled();
  await act(async () => root.render(<Page create={device.create} enabled />));
  expect(manager.accounts).toEqual([]);
  saved = true;
  await act(async () => device.changed());
  expect(manager.accounts).toEqual([sample]);
  await act(async () => root.render(<Page create={device.create} enabled={false} />));
  expect(device.stop).toHaveBeenCalledOnce();
  expect(manager.accounts).toEqual([]);
  expect(device.request).toHaveBeenCalledTimes(2);
});

it('isolates an in-flight external switch when the selected computer goes offline', async () => {
  const first = computer(async () => [{ ...sample, active: false, proxyRunning: true }], true);
  const other = computer(async () => [{ ...sample, active: false, proxyRunning: false }], true);
  await act(async () => root.render(<Page create={first.create} enabled />));
  let fail!: (error: Error) => void;
  first.request.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await act(async () => { void manager.perform('activate', sample.id); });
  expect(manager.busy).toBe(true);
  expect(first.request).toHaveBeenLastCalledWith('request', {
    operation: 'antigravityAccounts', request: { action: 'activate', id: sample.id },
  });
  await act(async () => root.render(<Page create={other.create} enabled />));
  await act(async () => fail(new Error('client.officialAccounts.networkFailed')));
  expect(manager.busy).toBe(false);
  expect(manager.error).toBe('');
  expect(manager.accounts[0]).toMatchObject({ id: sample.id, active: false, proxyRunning: false });
  expect(other.request).toHaveBeenCalledExactlyOnceWith('request', {
    operation: 'antigravityAccounts', request: { action: 'list' },
  });
});

it('keeps login push updates on shared connections and unsubscribes before detaching', async () => {
  let events!: ConnectionEvents;
  const delivered = vi.fn();
  const unavailable = vi.fn();
  const request = vi.fn(async (_method: string, input: { operation: string; watchId?: string }) =>
    input.operation === TOOL_WATCH ? { watching: true } : []);
  const stop = vi.fn();
  const create = (callbacks: ConnectionEvents) => {
    events = callbacks;
    return { start: callbacks.ready, stop, retryNow() {}, request,
      capabilitiesKnown: true, supportsGuiToolWatch: true } as unknown as ChatConnection;
  };
  await act(async () => root.render(<Page create={create} enabled />));
  const body = { operation: 'claudeLogin', loginId: 'mock' };
  const unsubscribe = accounts.claudeAccounts.watch!(body, delivered, unavailable);
  const watchId = request.mock.calls.at(-1)?.[1].watchId;
  expect(watchId).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith('request', { operation: TOOL_WATCH, watchId, input: body });
  const received = () => events.event({ method: TOOL_EVENT, params: { watchId, data: { status: 'complete' } } });
  received();
  expect(delivered).toHaveBeenCalledExactlyOnceWith({ status: 'complete' });
  await act(async () => root.render(<Page create={create} enabled={false} />));
  expect(request).toHaveBeenLastCalledWith('request', { operation: TOOL_UNWATCH, watchId });
  expect(request.mock.invocationCallOrder.at(-1)).toBeLessThan(stop.mock.invocationCallOrder[0]);
  received();
  unsubscribe();
  expect(delivered).toHaveBeenCalledOnce();
  expect(unavailable).not.toHaveBeenCalled();
});

it('uses the existing login fallback without sending watch commands to an older computer', async () => {
  const device = computer(async () => [], true);
  const fallback = vi.fn();
  await act(async () => root.render(<Page create={device.create} enabled />));
  const stop = accounts.claudeAccounts.watch!({ operation: 'claudeLogin', loginId: 'mock' }, vi.fn(), fallback);
  expect(fallback).toHaveBeenCalledExactlyOnceWith('legacy');
  expect(device.request).toHaveBeenCalledOnce();
  stop();
});
