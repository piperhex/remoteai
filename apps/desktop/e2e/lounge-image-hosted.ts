import { expect, type Page } from '@playwright/test';
import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';
import type { AttachmentBroker, BrokerRoute } from './lounge-attachments-support';

interface Channel {
  token: string;
  events: { sequence: number; payload: object; channel: string }[];
  send: BrokerRoute['send'];
  write?: (text: string) => void;
  close?: () => void;
}

/** Use the regular hosted channel for HTTP operations and WebSocket delivery. */
export async function hostedImageViewer(page: Page, broker: AttachmentBroker, dark: boolean) {
  if (dark) await page.setViewportSize({ width: 960, height: 720 });
  await page.addInitScript(() => localStorage.setItem('codex-switch:language', 'zh'));
  if (dark) await page.addInitScript(() => localStorage.setItem('codex-switch:global-font-size', '18'));
  await page.route('**/e2e/lounge-harness.html*', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<head>', '<head><meta name="codex-switch-runtime" content="hosted">');
    await route.fulfill({ response, body });
  });
  await page.route('**/__codex_switch__/api/invoke', route =>
    route.fulfill({ json: { ok: true, result: { ticket: 'host-ticket' } } }));
  let key = '';
  const receipts: { id: string; type: string }[] = [];
  const channels = new Map<string, Channel>();
  const socket = hostedEventsFixture({ streams: channels });
  await socket.route(page);
  let chat: Channel;
  const frame = (value: object) => chat.send(JSON.stringify(value));
  const bob = { id: 'bob', account: 'bob@example.test' };
  const alice = { id: 'alice', account: 'alice@example.test' };
  function message(text: string) {
    const request = JSON.parse(text);
    if (request.type === 'authenticate') {
      key = request.imageKeyV1;
      frame({ type: 'ready', user: alice, attachments: true, direct: true, receipts: true,
        imageReceipts: true, imagePreviewV1: true, blocked: [] });
      frame({ type: 'message', sender: bob, recipient: alice, text: '发给你两张图', receipts: true,
        id: crypto.randomUUID(), sentAt: new Date().toISOString(), images: [] });
    }
    if (request.type === 'watch') frame({ type: 'contacts', contacts: [{ id: bob.id, online: true }] });
    if (request.type === 'ping') frame({ type: 'pong' });
    if (request.type === 'receipt' || request.type === 'image-pending') receipts.push(request);
    if (request.type === 'receipt') frame({ type: 'receipt-confirm', id: request.id, status: request.status,
      from: bob.id, to: alice.id });
  }
  function open(endpoint: string) {
    const id = crypto.randomUUID();
    const events: Channel['events'] = [];
    const emit = (payload: object) => {
      events.push({ channel: 'lounge', sequence: events.length + 1, payload });
      socket.flush();
    };
    const channel: Channel = { token: 'fixture', events, send: raw => {
      const data = Buffer.from(raw).toString('base64');
      emit(Buffer.isBuffer(raw) ? { type: 'binary', data }
        : { type: 'chunk', data, offset: 0, total: Buffer.byteLength(raw) });
    } };
    if (endpoint === 'messages') { chat = channel; channel.write = message; }
    else broker.connect({ send: channel.send, onMessage: handle => { channel.write = handle; },
      onClose: close => { channel.close = close; } });
    channels.set(id, channel);
    emit({ type: 'ready' });
    return { id, token: 'fixture', result: null };
  }
  await page.route('**/__codex_switch__/streams', async route => {
    const request = route.request().postDataJSON();
    let result: unknown = null;
    if (request.action === 'open') result = open(request.args.endpoint);
    expect(['open', 'invoke', 'close']).toContain(request.action);
    if (request.action === 'invoke') {
      expect(request.command).toBe('hosted_lounge_send');
      expect(request.args.offset).toBe(0);
      channels.get(request.id)!.write!(Buffer.from(request.args.data, 'base64').toString());
    }
    if (request.action === 'close') channels.get(request.id)?.close?.();
    await route.fulfill({ json: { ok: true, result } }).catch(() => undefined);
  });
  await page.goto('/e2e/lounge-harness.html?mode=remote' + (dark ? '&dark' : ''));
  await expect.poll(() => key, { timeout: 20_000 }).toHaveLength(64);
  await page.getByRole('button', { name: '在线交流', exact: true }).click();
  await page.getByRole('button', { name: '与 bob 私聊', exact: true }).filter({ visible: true }).click();
  return { frame, imageKey: () => key, receipts };
}
