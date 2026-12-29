import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { ChatSessionsFixture } from '../../../shared/testing/chatSessions.mjs';
import './chat-harness-types';
import type { DisplayRequest, HostState } from '../../../shared/android-display/protocol';
import { enterDiscovery, preferences, startWeb } from './mind-map-support';

declare global {
  interface Window {
    androidHost: (request: object, remoteOwner?: string) => Promise<unknown>;
    observeAndroidState: (owner?: string) => Promise<unknown>;
    androidCapture?: string;
  }
}

export type Mode = 'local' | 'remote' | 'web';
interface Layout { dark: boolean; large: boolean; manyHosts?: boolean }
export const layouts = [
  { suffix: 'light', dark: false, large: false },
  { suffix: 'dark', dark: true, large: true },
  { suffix: 'light-large', dark: false, large: true },
  { suffix: 'dark-default', dark: true, large: false },
];

// Keep a small failure trace without recording input, device IDs, pairing
// codes, media, application catalogs or viewer credentials.
function hostTrace() {
  const history: string[] = [];
  const started = performance.now();
  const note = (action: string, result: string) => {
    history.push(Math.round(performance.now() - started) + 'ms ' + action + ' ' + result);
    if (history.length > 32) history.shift();
  };
  return {
    begin: (action: string) => {
      const tracked = ['open', 'resize', 'restart', 'close', 'attach', 'reset'].includes(action);
      if (tracked) note(action, 'requested');
      return (error?: string) => {
        if (error) note(action, /^client\.androidDisplay\.\w+$/.test(error) ? error : 'failed');
        else if (tracked) note(action, 'completed');
      };
    },
    report: () => console.log('Recent Android host operations', history),
  };
}

export function deviceBridge() {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const file = resolve('../../crates/android-display/target/debug/examples/test-host' + suffix);
  const child = spawn(file, [], { windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  child.stderr.pipe(process.stderr);
  let next = 0;
  const calls: DisplayRequest[] = [];
  const trace = hostTrace();
  const pending = new Map<number, {
    resolve: (data: unknown) => void;
    reject: (error: Error) => void;
    complete: (error?: string) => void;
  }>();
  lines.on('line', line => {
    const { id, data, error } = JSON.parse(line);
    const waiter = pending.get(id);
    pending.delete(id);
    waiter?.complete(error);
    if (error) waiter?.reject(new Error(error));
    else waiter?.resolve(data);
  });
  const exited = once(child, 'close');
  const request = (request: DisplayRequest, remoteOwner?: string) => new Promise<unknown>((resolve, reject) => {
    calls.push(request);
    pending.set(++next, { resolve, reject, complete: trace.begin(request.action) });
    child.stdin.write(JSON.stringify({ id: next, request, remoteOwner }) + '\n');
  });
  // Simulate a single lost display in the dashboard without disconnecting the user's ADB transport.
  let interrupted: string | undefined;
  const present = async (input: DisplayRequest, remoteOwner?: string) => {
    const data = await request(input, remoteOwner);
    if (interrupted && input.action === 'state') {
      const tab = (data as HostState).sessions.find(item => item.id === interrupted);
      if (tab) tab.connected = false;
    }
    return data;
  };
  return { calls, request: present, report: trace.report,
    state: () => request({ action: 'state' }) as Promise<HostState>,
    reportInterruption: (id?: string) => { interrupted = id; },
    close: async () => { child.stdin.end(); expect((await exited)[0]).toBe(0); } };
}

export type Bridge = ReturnType<typeof deviceBridge>;
type DashboardBridge = Pick<Bridge, 'request'> & { observeState?: () => Promise<HostState> };

async function exposeAndroidHost(page: Page, bridge: DashboardBridge) {
  await page.exposeFunction('androidHost', bridge.request);
  await page.exposeFunction('observeAndroidState', (owner?: string) =>
    bridge.observeState ? bridge.observeState() : bridge.request({ action: 'state' }, owner));
}

export async function relay(context: BrowserContext) {
  await context.route('**/src/nativeRtc/connection.ts*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'export const createNativeRtcConnection = configuration => new RTCPeerConnection(configuration);',
  }));
  const sessions = new ChatSessionsFixture();
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const endpoint = 'ws://127.0.0.1:' + (server.address() as AddressInfo).port;
  server.on('connection', socket => {
    let joined = false;
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString());
      if (joined) return sessions.route(socket, frame);
      joined = true;
      sessions.join(socket, { role: frame.role, deviceId: frame.deviceId, ownerId: 'owner',
        expiresAt: Date.now() + 300_000 }, frame, []);
    });
    socket.on('close', () => sessions.disconnect(socket));
  });
  return { endpoint, close: async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}

async function remoteHost(page: Page, bridge: DashboardBridge, endpoint: string, device = 'computer-one') {
  const host = await page.context().newPage();
  // Only the relay host uses this stub. Detached windows load the real desktop entry.
  await host.route('**/src/remoteChat/sessionCipher.ts*', route => route.fulfill({
    contentType: 'application/javascript', body: 'export const desktopSessionCrypto = {};',
  }));
  await exposeAndroidHost(host, bridge);
  await host.addInitScript(() => {
    window.demoHostRequest = async (message, owner, dispatch) => {
      if (message.method === 'connect') return { ...dispatch(message) as object,
        androidDisplayV1: true, guiToolWatchV1: true };
      const body = message.body as { operation?: string; request: object };
      if (body?.operation === 'guiAndroidDisplayV1') return window.androidHost(body.request, owner);
      return dispatch(message);
    };
  });
  await host.goto('/e2e/chat-harness.html?role=desktop&demo&device=' + device + '&blocked=true&socket='
    + encodeURIComponent(endpoint));
  await expect(host.locator('#status')).toHaveText('registered');
  await page.bringToFront();
}

export async function connectWebComputer(page: Page, endpoint: string, manyHosts = false) {
  const office = { deviceId: 'computer-one', name: 'Office PC', platform: 'Windows', online: true,
    capabilities: [], localProxyRunning: false, lastSeenAt: new Date().toISOString() };
  const devices = manyHosts ? [
    { ...office, ipAddress: '192.168.0.20' },
    { ...office, deviceId: 'computer-two', name: 'Home PC', platform: 'macos', ipAddress: '192.168.0.21' },
    { ...office, deviceId: 'offline', name: 'Offline PC', platform: 'linux', online: false },
    { ...office, deviceId: 'duplicate', ipAddress: '192.168.0.42' },
    ...Array.from({ length: 12 }, (_, index) => ({ ...office, deviceId: 'host-' + index,
      name: 'Studio ' + (index + 1), platform: 'linux' })),
  ] : [office];
  await page.route('**/devices', route => route.fulfill({ json: { devices } }));
  await page.routeWebSocket('**/device-switch', socket => {
    socket.onMessage(() => socket.send(JSON.stringify({ type: 'devices-snapshot', devices })));
  });
  await page.routeWebSocket('**/device-chat', socket => {
    const link = new WebSocket(endpoint);
    const open = once(link, 'open');
    socket.onMessage(data => { void open.then(() => link.send(data)); });
    link.on('message', data => socket.send(String(data)));
    socket.onClose(() => link.close());
  });
}

async function webDashboard(page: Page, endpoint: string, manyHosts?: boolean) {
  await startWeb(page);
  await connectWebComputer(page, endpoint, manyHosts);
  await enterDiscovery(page, 'web', process.env.REMOTEAI_ANDROID_TEST_WEB || 'http://127.0.0.1:15489/web/');
}

async function desktopDashboard(page: Page, endpoint: string, { dark, large, manyHosts }: Layout) {
  await page.route('**/src/remoteChat/sessionCipher.ts*', async route => {
    const response = await route.fetch();
    const module = (await response.text()).replace(/import \{ isDesktopApp \} from [^;]+;/,
      'const isDesktopApp = false;');
    return route.fulfill({ response, body: module });
  });
  await page.routeWebSocket('wss://fixture.test/**', () => {});
  await page.goto('/e2e/remote-gui-harness.html?ports&androidDisplay&socket=' + encodeURIComponent(endpoint)
    + (dark ? '&dark' : '') + (large ? '&font=18' : '') + (manyHosts ? '&localAgent&moreHosts' : ''));
  await page.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click({ timeout: 45_000 });
}

export async function dashboard(page: Page, bridge: DashboardBridge, endpoint: string,
  options: Layout & { mode: Mode }) {
  const { mode, dark, large } = options;
  // Cold Vite transforms can outlast the much shorter interaction and frame assertions.
  page.setDefaultNavigationTimeout(60_000);
  page.on('pageerror', error => console.warn(error.message));
  await page.setViewportSize(large ? { width: 960, height: 760 } : { width: 1360, height: 850 });
  await preferences(page, large ? 18 : 14, dark);
  if (mode !== 'local') await remoteHost(page, bridge, endpoint);
  if (options.manyHosts) {
    await remoteHost(page, { request: async () => ({ devices: [], sessions: [] }) }, endpoint, 'computer-two');
  }
  // In desktop remote mode use an empty local host so fallback cannot make the assertions pass.
  await exposeAndroidHost(page, mode === 'local' ? bridge : { request: async () => ({ devices: [], sessions: [] }) });
  if (mode === 'web') await webDashboard(page, endpoint, options.manyHosts);
  else await desktopDashboard(page, endpoint, options);
}
