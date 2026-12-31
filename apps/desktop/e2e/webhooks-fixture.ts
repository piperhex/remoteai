import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { InboxEntry, Project, Webhook, WebhookRequest } from '../../../shared/webhooks/protocol';
import { cloudStorage, enterDiscovery, preferences, startDesktop, startWeb } from './mind-map-support';

export type Mode = 'local' | 'remote' | 'web';
export const local = '00000000-0000-4000-8000-000000000001';
export const remote = '00000000-0000-4000-8000-000000000002';
export const demoKey = 'whk_' + 'example'.padEnd(43, '0');
const device = { deviceId: remote, name: 'Office PC', platform: 'windows', online: true,
  capabilities: ['webhooks-v1', 'webhooks-account-v1'] };
export const reviews = 'D:\\Projects\\reviews';
const sampleProjects: Record<string, Project[]> = {
  [local]: [{ name: '远程助手', cwd: 'C:\\Code\\remoteai' }],
  [remote]: [{ name: '代码评审', cwd: reviews }, { name: '空项目', cwd: 'D:\\Projects\\empty' }],
};
const createdAt = '2026-12-27T01:30:00Z';
const message = '评审完成，发现两处需要确认的问题。\n\n1. 保存前需要检查名称是否为空。\n2. 网络超时后，重新提交可能产生重复记录。';

export class HookFixture {
  hooks: Webhook[] = [];
  messages: InboxEntry[] = [];
  projects = structuredClone(sampleProjects);
  projectPageSize = 50;
  inboxPageSize = 100;
  legacy = false;
  refreshes = 0;
  chat?: { threadId: string; name: string; cwd: string };
  forwardTargets = true;
  waitFor?: (request: WebhookRequest) => Promise<void> | undefined;
  inactive = new Set<string>();
  pushWeb?: (type: string) => void;
  catalogReply?: unknown;
  loadingProjects?: Promise<void>;
  requests: WebhookRequest[] = [];
  openedUrls: string[] = [];
  connected = true;
  deviceRouting = true;
  requestTargets = true;
  extraComputers: { deviceId: string; name: string }[] = [];
  status = 200;
  problem?: string;
  publicBaseUrl?: string | null;

  create(deviceId: string, name = 'Dot', cwd?: string) {
    this.reply({ action: 'create', name, deviceId, cwd });
  }

  receive(count = 1, deviceId = this.hooks[0].deviceId) {
    if (!deviceId) throw new Error('An unbound webhook needs a device ID');
    this.messages = Array.from({ length: count }, (_, index) => ({
      id: randomUUID(), deviceId, hookId: this.hooks[0].id, title: '代码评审 · PR #' + (42 + index),
      source: this.hooks[0].name, message, createdAt, handled: index === 2,
    }));
  }

  reply(request?: WebhookRequest) {
    if (request) this.requests.push(request);
    else this.refreshes++;
    return { status: this.status, data: this.status === 200 ? this.data(request) : { error: this.problem } };
  }

  async respond(request?: WebhookRequest) {
    if (request?.action === 'projects') await this.loadingProjects;
    if (request) await this.waitFor?.(request);
    return this.reply(request);
  }

  private page(cursor?: string) {
    const start = cursor ? this.messages.findIndex(item => item.id === cursor) + 1 : 0;
    const end = start + this.inboxPageSize;
    const messages = this.messages.slice(start, end).map(item => ({ ...item, message: item.message.slice(0, 24) }));
    return { messages, nextCursor: end < this.messages.length ? messages.at(-1)?.id : undefined };
  }

  private index(cursor?: string, search?: string) {
    const list = search ? this.messages.filter(row => [row.source, row.title, row.message]
      .some(text => text.toLowerCase().includes(search.toLowerCase()))) : this.messages;
    const start = Number(cursor ?? 0);
    const end = start + this.inboxPageSize;
    const index = list.slice(start, end).map(({ id, handled, threadId, forwardDeviceId }) =>
      ({ id, handled, threadId, forwardDeviceId }));
    return { index, nextCursor: end < list.length ? String(end) : undefined };
  }

  private data(request?: WebhookRequest) {
    const { publicBaseUrl } = this;
    if (!request) return {
      computers: [device, { deviceId: local, name: 'Studio PC' }, ...this.extraComputers]
        .map(({ deviceId, name }) => {
          const connected = this.connected && !this.inactive.has(deviceId);
          return { deviceId, name, connected, projects: connected };
        }),
      hooks: this.hooks.filter(item => item.deviceId !== null), publicBaseUrl,
      forwardTargets: this.forwardTargets || undefined,
      requestTargets: this.requestTargets || undefined,
      unboundHooks: this.deviceRouting ? this.hooks.filter(item => item.deviceId === null) : undefined,
      ...(this.legacy ? this.page() : { ...this.index(), inboxStatuses: true }),
    };
    const { action } = request;
    if (action === 'older') return this.page(request.id);
    if (action === 'inboxIndex') return this.index(request.cursor, request.search);
    if (action === 'inboxStatuses') {
      const statuses = request.ids.map(id => ({
        id, handled: this.messages.find(row => row.id === id)?.handled ?? null,
      }));
      return { statuses };
    }
    if (action === 'inboxHeaders') {
      const headers = this.messages.filter(row => request.ids.includes(row.id))
        .map(({ id, deviceId, hookId, source, title, createdAt, cwd }) =>
          ({ id, deviceId, hookId, source, title, createdAt, cwd }));
      return { headers };
    }
    if (action === 'pending') return { pending: this.messages.filter(item => !item.handled).length };
    if (action === 'projects') {
      const search = request.search ?? '';
      const filtered = (this.projects[request.deviceId] ?? []).filter(p => (p.name + p.cwd).includes(search));
      const offset = Number(request.cursor ?? 0);
      const end = offset + this.projectPageSize;
      return { projects: filtered.slice(offset, end), nextCursor: end < filtered.length ? String(end) : null };
    }
    if (action === 'create' || action === 'createUnbound') {
      const id = randomUUID();
      this.hooks.unshift({ id, createdAt, name: request.name, enabled: true, lastUsedAt: null,
        deviceId: action === 'create' ? request.deviceId : null,
        defaultCwd: action === 'create' ? request.cwd : undefined });
      return { id, key: demoKey, publicBaseUrl };
    }
    if (action === 'conversations' || action === 'targetConversations') {
      const entry = this.messages.find(item => item.id === request.id)!;
      const deviceId = action === 'targetConversations' ? request.deviceId : entry.deviceId;
      const cwd = action === 'targetConversations' ? request.cwd
        : this.hooks.find(item => item.id === entry.hookId && item.deviceId === entry.deviceId)?.defaultCwd;
      const items = this.chat ? [this.chat] : deviceId === local ? [
        { threadId: 'local-1', name: '更新使用指南', cwd: 'C:\\Code\\remoteai' },
        { threadId: 'local-2', name: '整理反馈', cwd: null },
      ] : [
        { threadId: 'thread-1', name: '同步服务的异常处理', cwd: 'D:\\Projects\\sync' },
        { threadId: 'thread-2', name: '改进合并请求的检查流程', cwd: 'D:\\Projects\\reviews' },
      ];
      return { ...(action === 'targetConversations' ? { deviceId, cwd } : {}),
        conversations: items.filter(item => (!cwd || item.cwd === cwd)
        && item.name.includes(request.search || '')), nextCursor: null };
    }
    const id = request.id;
    if (action === 'rotate') return { id, key: 'whk_' + 'rotated'.padEnd(43, '0'), publicBaseUrl };
    const hook = this.hooks.find(item => item.id === id);
    if (hook) {
      if (action === 'setTarget' || action === 'clearTarget') {
        hook.deviceId = action === 'setTarget' ? request.deviceId : null;
        hook.defaultCwd = action === 'setTarget' ? request.cwd : undefined;
        return { id, deviceId: hook.deviceId, defaultCwd: hook.defaultCwd ?? '' };
      }
      if (action === 'setProject') {
        hook.defaultCwd = request.cwd || undefined;
        return { id, defaultCwd: request.cwd };
      }
      if (action === 'delete') this.hooks = this.hooks.filter(item => item.id !== id);
      else hook.enabled = action === 'enable';
      return { id };
    }
    const entry = this.messages.find(item => item.id === id)!;
    if (action === 'open') return entry;
    if (action === 'remove') this.messages = this.messages.filter(item => item.id !== id);
    entry.handled = action === 'resolve' || action === 'forward' || action === 'forwardTo';
    if (action === 'forward' || action === 'forwardTo') {
      if (action === 'forwardTo') entry.deviceId = entry.forwardDeviceId = request.deviceId;
      entry.threadId = request.threadId || 'thread-3';
      return { status: 'sent', threadId: entry.threadId, turnId: 'turn', deviceId: entry.forwardDeviceId };
    }
    return { id };
  }
}

export async function start(page: Page, mode: Mode | 'phone', fixture: HookFixture, size = 14, dark = false,
  endpoint?: string) {
  await preferences(page, size, dark);
  if (mode === 'web' || mode === 'phone') {
    await startWeb(page);
    if (endpoint) {
      const { connectWebComputer } = await import('./android-display-host');
      await connectWebComputer(page, endpoint);
    }
    await page.route('https://map.test/devices', route => route.fulfill({ json: { devices: [device] } }));
    await page.routeWebSocket('wss://map.test/device-switch', socket => {
      socket.onMessage(message => {
        const input = JSON.parse(String(message));
        if (input.type !== 'subscribe-devices') return;
        if (input.capabilities?.includes('webhooks-account-v1')) {
          fixture.pushWeb = type => socket.send(JSON.stringify({ type }));
        }
        socket.send(JSON.stringify({ type: 'devices-snapshot', devices: [device] }));
      });
    });
    await page.route('https://map.test/api/v1/account/webhooks*', async route => {
      const call = route.request();
      expect(call.headers().authorization).toBe('Bearer fixture');
      const request = call.postData() ? call.postDataJSON() as WebhookRequest : undefined;
      expect(new URL(call.url()).search).toBe(request ? '' : '?inbox=index');
      const { status, data } = await fixture.respond(request);
      await route.fulfill({ status, json: data });
    });
  } else {
    const storage = cloudStorage();
    storage.accountHost = (command, args) => {
      if (command === 'plugin:opener|open_url') {
        fixture.openedUrls.push((args as { url: string }).url);
        return null;
      }
      if (command === 'codex_gui_devices') return {
        currentDeviceId: local, currentDeviceName: 'Studio PC', currentDevicePlatform: 'windows',
        identity: { baseUrl: 'https://map.test', userId: 'fixture' }, devices: [device],
      };
      if (command === 'plugin:event|emit_to' && (args as { event: string }).event.startsWith('webhook-projects-')) {
        fixture.catalogReply = args;
        return null;
      }
      if (command !== 'cloud_webhooks') return;
      const input = args as { request?: WebhookRequest; identity: unknown };
      expect(input).not.toHaveProperty('deviceId');
      expect(input.identity).toEqual({ baseUrl: 'https://map.test', userId: 'fixture' });
      return fixture.respond(input.request);
    };
    await startDesktop(page, storage, () => ({}));
  }
  await enterDiscovery(page, mode, 'http://127.0.0.1:15648/web/');
}
