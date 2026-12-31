import { describe, expect, it, vi } from 'vitest';
import { getLanguage, setLanguage, t } from '../../../../../shared/localization/browserClient';
import { allExamples, operations, requestExample, type ExampleTarget } from '../../../../../shared/webhooks/examples';
import { hookAddress, secureServer, settingsPath, webhookClient } from '../../../../../shared/webhooks/protocol';

const host = 'https://app.example.test/service';
const id = '00000000-0000-4000-8000-000000000001';
const deviceId = '00000000-0000-4000-8000-000000000003';
const computers = [{ deviceId, name: 'Studio', connected: true, projects: true }];
const dot = { name: 'Dot', deviceId };
const key = 'whk_' + 'example'.padEnd(43, '0');
const cwd = 'D:\\Projects\\代码评审 A';
const fixedTarget = { routing: 'fixed', deviceId, deviceName: 'Studio', cwd, requestTargets: true } as const;

function samplePayload(command: string) {
  const payload = command.match(/--data-binary @- <<'JSON'\n([\s\S]+)\nJSON$/);
  expect(payload).not.toBeNull();
  return JSON.parse(payload![1]) as Record<string, unknown>;
}

function checkExampleTarget(command: string, target: ExampleTarget, action: string) {
  const body = samplePayload(command);
  expect(body.action).toBe(action);
  if (target.routing === 'request') {
    expect(body.deviceId).toBe(action === 'device.list' ? undefined : 'DEVICE_ID');
    expect(body).not.toHaveProperty('cwd');
    expect(command).not.toContain('Studio');
    expect(command).not.toContain(cwd);
    return body;
  }
  expect(command).toContain(t('client.webhooks.target'));
  expect(command).toContain(t('client.webhooks.defaultProject'));
  expect(command).toContain('Studio');
  expect(command).toContain(deviceId);
  expect(command).toContain(cwd);
  expect(command).not.toContain('DEVICE_ID');
  const sendId = target.routing === 'fixed' && (target.requestTargets || action !== 'device.list');
  expect(body.deviceId).toBe(sendId ? deviceId : undefined);
  expect(body.cwd).toBe(target.requestTargets || action.startsWith('conversation.') ? cwd : undefined);
  return body;
}

describe('Webhook client', () => {
  it('keeps the endpoint pinned to the signed-in service and current account', async () => {
    expect(settingsPath).toBe('/api/v1/account/webhooks');
    expect(hookAddress(host + '/', id)).toBe(host + '/api/v1/webhooks/' + id);
    expect(hookAddress('https://codex.onepiper.cloud', id)).toBe('https://codex.onepiper.cloud/api/v1/webhooks/' + id);
    await expect(webhookClient(host, vi.fn()).create({ name: 'a', deviceId: '../devices' })).rejects.toThrow();
    expect(() => hookAddress(host, '?key=example')).toThrow();
    expect(secureServer('http://127.0.0.1:18080')).toBe(true);
    const send = vi.fn();
    for (const base of ['http://pc.example.test', 'http://localhost.example.test', 'file:///tmp',
      host + '?hint=1', host + '#login', 'https://user:pass@app.example.test']) {
      await expect(webhookClient(base, send).create(dot)).rejects.toMatchObject({ key: 'client.webhooks.secure' });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('uses the public HTTPS gateway for new keys, rotation, stored hooks and all external examples', async () => {
    const publicBaseUrl = 'https://hooks.example.org:8443/relay/';
    const address = publicBaseUrl + 'api/v1/webhooks/' + id;
    const hook = { id, ...dot, enabled: true, createdAt: 'today', lastUsedAt: null };
    for (const service of [host, 'https://admin.lan', 'http://127.0.0.1:8080']) {
      const transport = vi.fn().mockResolvedValueOnce({ status: 201, data: { id, key, publicBaseUrl } })
        .mockResolvedValueOnce({ status: 200, data: { id, key, publicBaseUrl } })
        .mockResolvedValueOnce({ status: 200, data: { hooks: [hook], messages: [], computers, publicBaseUrl } });
      const client = webhookClient(service, transport);
      expect(await client.create(dot)).toEqual({ id, key, address });
      expect(await client.rotate(id)).toEqual({ id, key, address });
      const snapshot = await client.snapshot();
      expect(snapshot.hooks).toEqual([{ ...hook, address }]);
      for (const operation of operations) {
        const example = requestExample(snapshot.hooks[0].address!, operation.action, fixedTarget);
        expect(example).toContain(address);
        expect(example).not.toContain(service);
        expect(example).not.toContain(key);
      }
      expect(transport.mock.calls).toEqual([
        [{ action: 'create', ...dot }], [{ action: 'rotate', id }], [undefined],
      ]);
    }
  });

  it('never copies loopback, private or ambiguous URLs, even as an explicit override', async () => {
    const invalid = [null, '', {}, 'http://127.0.0.1:8080', 'http://hooks.example.org', 'https://localhost',
      'https://host', 'https://PC.LOCAL.', 'https://admin.lan', 'https://gateway.internal', 'https://127.1',
      'https://10.1.2.3', 'https://192.168.1.1', 'https://172.31.4.1', 'https://169.254.1.1',
      'https://100.64.1.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://[fd00::1]', 'https://[fe80::1]',
      'https://[2001:db8::1]', 'https://[2002::1]', 'https://192.0.2.1', 'https://home.arpa', 'https://hooks.invalid',
      host + '?key=secret', host + '#login', host + '/%2e%2e', host + '/%2f', 'https://a:b@hooks.example.org'];
    for (const publicBaseUrl of invalid) {
      expect(hookAddress(publicBaseUrl, id)).toBeUndefined();
      const send = vi.fn().mockResolvedValue({ status: 201, data: { id, key, publicBaseUrl } });
      // An invalid override must not fall back to the signed-in origin or hide an already-issued key.
      const issued = await webhookClient(host, send).create(dot);
      expect(issued.key).toBe(key);
      expect(issued.address).toBeUndefined();
    }
    const ipv6 = 'https://[2001:4860:4860::8888]';
    expect(hookAddress(ipv6, id)).toBe(ipv6 + '/api/v1/webhooks/' + id);
  });

  it('keeps the key out of snapshots and all copyable examples when switching languages', async () => {
    const transport = vi.fn().mockResolvedValueOnce({ status: 201, data: { id, key } })
      .mockResolvedValueOnce({ status: 200, data: { hooks: [], messages: [], computers } });
    const webhooks = webhookClient(host, transport);
    const issued = await webhooks.create({ name: '  Dot  ', deviceId });
    expect(issued).toEqual({ id, key, address: host + '/api/v1/webhooks/' + id });
    expect(transport).toHaveBeenCalledWith({ action: 'create', ...dot });
    expect(JSON.stringify(await webhooks.snapshot())).not.toContain(key);
    const language = getLanguage();
    try {
      for (const locale of ['zh', 'en', 'ja', 'ru'] as const) {
        setLanguage(locale);
        expect(getLanguage()).toBe(locale);
        for (const operation of operations) {
          const example = requestExample(issued.address!, operation.action, fixedTarget);
          expect(example).toContain('Authorization: Bearer $WEBHOOK_KEY');
          expect(example).toContain('"action": "' + operation.action + '"');
          expect(example).not.toContain(key);
          expect(t(operation.label)).not.toBe(operation.label);
          expect(t(operation.hint)).not.toBe(operation.hint);
        }
      }
    } finally {
      setLanguage(language);
    }
  });

  it('validates drafts and treats a lost acknowledgment as uncertain without replay', async () => {
    const send = vi.fn().mockRejectedValue(new Error('disconnected'));
    const webhooks = webhookClient(host, send);
    await expect(webhooks.forward({ id, message: '   ' })).rejects.toMatchObject({ key: 'client.webhooks.invalid' });
    await expect(webhooks.forward({ id, message: '中'.repeat(22_000) })).rejects.toMatchObject({
      key: 'client.webhooks.tooLong',
    });
    await expect(webhooks.forward({ id, threadId: 'a', cwd: '/tmp', message: 'go' })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    const draft = { id, threadId: 'a', message: 'review' };
    await expect(webhooks.forward(draft)).rejects.toMatchObject({ key: 'client.webhooks.unknown' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ action: 'forward', ...draft });
  });

  it('copies an independent, localized request for every action with only the applicable IDs and titles', () => {
    const address = hookAddress(host, id)!;
    const language = getLanguage();
    try {
      for (const locale of ['zh', 'en', 'ja', 'ru'] as const) {
        setLanguage(locale);
        const targets: ExampleTarget[] = [
          fixedTarget, { ...fixedTarget, requestTargets: false }, { routing: 'request' },
          { ...fixedTarget, routing: 'legacy', requestTargets: false },
        ];
        for (const target of targets) {
          const { routing } = target;
          const text = allExamples(address, target);
          expect(text).toContain(t('client.webhooks.guideIntro'));
          expect(text).toContain(t('client.webhooks.guideTitle'));
          expect(text).toContain(t('client.webhooks.guideRetry'));
          expect(text).not.toContain(key);
          const commands = text.split('```bash\n').slice(1).map(value => value.split('\n```')[0]);
          expect(commands).toHaveLength(routing === 'legacy' ? 7 : 8);
          expect(text.includes('device.list')).toBe(routing !== 'legacy');
          for (const { action, label, hint } of operations) {
            if (routing === 'legacy' && action === 'device.list') continue;
            const command = requestExample(address, action, target);
            expect(commands).toContain(command);
            expect(text).toContain(`## ${t(label)} · ${action}\n\n${t(hint)}`);
            expect(command).toContain(address);
            expect(command).toContain('Authorization: Bearer $WEBHOOK_KEY');
            const body = checkExampleTarget(command, target, action);
            if (action === 'message') expect(body.title).toBe(t('client.webhooks.sampleTitle'));
            else if (action === 'conversation.create') expect(body.title).toBe(t('client.webhooks.sampleChatTitle'));
            else expect(body).not.toHaveProperty('title');
          }
        }
      }
    } finally {
      setLanguage(language);
    }
  });

  it('uses a known computer without inventing a project or including other webhook fields', () => {
    const address = hookAddress(host, id)!;
    const target = { ...fixedTarget, deviceName: undefined, cwd: '', key, name: 'Private integration' };
    const guide = allExamples(address, target);
    expect(guide).not.toContain(key);
    expect(guide).not.toContain(target.name);
    for (const { action } of operations) {
      const command = requestExample(address, action, target);
      expect(guide).toContain(command);
      expect(command).not.toContain(t('client.webhooks.defaultProject'));
      const payload = samplePayload(command);
      expect(payload.deviceId).toBe(deviceId);
      expect(payload).not.toHaveProperty('cwd');
    }
  });

  it('keeps multiline computer names inside a shell comment and special paths in quoted JSON', () => {
    const target = { ...fixedTarget, deviceName: 'Studio\r\nnext\u2028line', cwd: "/project/'$HOME $(echo test)`x`" };
    const command = requestExample(hookAddress(host, id)!, 'message', target);
    expect(command.split('\n')[0]).toContain('Studio  next line');
    expect(command.split('\n')[1]).toMatch(/^curl /);
    expect(samplePayload(command)).toMatchObject({ cwd: target.cwd, deviceId });
  });

  it('keeps older account snapshots valid and requires explicit changes to the scope of a key', async () => {
    const fixed = { id, ...dot, enabled: true, createdAt: '2026-12-26', lastUsedAt: null };
    const unbound = { ...fixed, id: deviceId, deviceId: null, createdAt: '2026-12-28', key };
    const legacy = { computers, messages: [], hooks: [fixed] };
    const send = vi.fn().mockResolvedValueOnce({ status: 200, data: legacy })
      .mockResolvedValueOnce({ status: 200, data: { ...legacy, unboundHooks: [unbound], requestTargets: true } })
      .mockResolvedValueOnce({ status: 201, data: { id, key } })
      .mockResolvedValueOnce({ status: 200, data: { id, deviceId, defaultCwd: '/code' } })
      .mockResolvedValueOnce({ status: 200, data: { id, deviceId: null, defaultCwd: '' } });
    const client = webhookClient(host, send);
    expect(await client.snapshot()).toMatchObject({ deviceRouting: false, requestTargets: false });
    const snapshot = await client.snapshot();
    expect(snapshot.deviceRouting).toBe(true);
    expect(snapshot.requestTargets).toBe(true);
    expect(snapshot.hooks.map(hook => hook.deviceId)).toEqual([null, deviceId]);
    expect(JSON.stringify(snapshot)).not.toContain(key);
    await client.create({ name: ' Dot ', deviceId: null });
    await client.setTarget(id, { deviceId, cwd: '/code' });
    await client.setTarget(id, { deviceId: null });
    await expect(client.create({ name: 'x', deviceId: null, cwd: '/secret' })).rejects.toThrow();
    await expect(client.setTarget(id, { deviceId: null, cwd: '/secret' })).rejects.toThrow();
    await expect(client.setTarget(id, { deviceId: '' })).rejects.toThrow();
    expect(send.mock.calls.slice(2)).toEqual([
      [{ action: 'createUnbound', name: 'Dot' }],
      [{ action: 'setTarget', id, deviceId, cwd: '/code' }],
      [{ action: 'clearTarget', id }],
    ]);
  });

  it('rejects ambiguous bindings in the dashboard and mismatched saved targets', async () => {
    const hook = { id, ...dot, enabled: true, createdAt: 'today', lastUsedAt: null };
    const data = { computers, messages: [], hooks: [] };
    for (const invalid of [
      { hooks: [{ ...hook, deviceId: null }] }, { unboundHooks: null }, { unboundHooks: [hook] },
      { unboundHooks: [{ ...hook, deviceId: null, defaultCwd: '/unsafe' }] },
    ]) {
      const send = vi.fn().mockResolvedValue({ status: 200, data: { ...data, ...invalid } });
      await expect(webhookClient(host, send).snapshot()).rejects.toThrow();
    }
    const send = vi.fn().mockResolvedValue({ status: 200, data: { id, deviceId: null, defaultCwd: '' } });
    await expect(webhookClient(host, send).setTarget(id, { deviceId })).rejects.toThrow();
  });

  it('rejects invalid credentials, mismatched records, and invalid destinations in replies', async () => {
    const send = vi.fn().mockResolvedValueOnce({ status: 201, data: { id, key: 'bad' } })
      .mockResolvedValueOnce({ status: 200, data: { computers, hooks: [], index: [{ id, handled: false }] } })
      .mockResolvedValueOnce({ status: 200, data: {
        id: '00000000-0000-4000-8000-000000000002', deviceId, hookId: id, source: 'Dot', title: 'Review',
        message: 'body', createdAt: '2026-12-27T01:30:00Z', handled: false,
      } })
      .mockResolvedValueOnce({ status: 200, data: { conversations: [{ threadId: '../a', name: 'a' }] } });
    const webhooks = webhookClient(host, send);
    await expect(webhooks.create(dot)).rejects.toThrow();
    await webhooks.snapshot();
    await expect(webhooks.open(id)).rejects.toThrow();
    await expect(webhooks.conversations(id, '')).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(4);
  });
  it('uses a computer for project discovery and a trusted entry ID for conversation discovery', async () => {
    const cwd = '/git/empty';
    const page = { projects: [{ name: 'No history', cwd }], nextCursor: '50' };
    const send = vi.fn().mockResolvedValueOnce({ status: 200, data: page })
      .mockResolvedValueOnce({ status: 201, data: { id, key } })
      .mockResolvedValueOnce({ status: 200, data: { id, defaultCwd: '' } })
      .mockResolvedValueOnce({ status: 200, data: { conversations: [] } })
      .mockResolvedValueOnce({ status: 409, data: { error: 'project_mismatch' } });
    const client = webhookClient(host, send);
    expect(await client.projects(deviceId, 'empty')).toEqual(page);
    await client.create({ ...dot, cwd });
    await client.setProject(id, '');
    await client.conversations(id, 'review', 'next');
    const draft = { id, message: 'review', threadId: 'wrong' };
    await expect(client.forward(draft)).rejects.toMatchObject({ key: 'client.webhooks.projectMismatch' });
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { action: 'projects', deviceId, search: 'empty' }, { action: 'create', ...dot, cwd },
      { action: 'setProject', id, cwd: '' }, { action: 'conversations', id, search: 'review', cursor: 'next' },
      { action: 'forward', ...draft },
    ]);
  });

  it('scopes project searches and sends to the reviewed computer without changing the hook', async () => {
    const target = { deviceId, cwd: '/code' };
    const dashboard = { computers, messages: [], hooks: [], unboundHooks: [] };
    const send = vi.fn().mockResolvedValueOnce({ status: 200, data: dashboard })
      .mockResolvedValueOnce({ status: 200, data: { ...dashboard, forwardTargets: true } })
      .mockResolvedValueOnce({ status: 200, data: { ...target, conversations: [], nextCursor: 'two' } })
      .mockResolvedValueOnce({ status: 200, data: { deviceId, threadId: 'one', status: 'steered' } })
      .mockResolvedValueOnce({ status: 200, data: { deviceId, threadId: 'new', status: 'sent' } });
    const client = webhookClient(host, send);
    expect((await client.snapshot()).forwardTargets).toBe(false);
    expect((await client.snapshot()).forwardTargets).toBe(true);
    expect(await client.conversations(id, 'foo', 'one', target)).toEqual({ conversations: [], nextCursor: 'two' });
    const append = { id, message: 'reviewed', threadId: 'one', ...target };
    const create = { id, message: 'new', deviceId, cwd: '' };
    expect(await client.forward(append)).toBe('one');
    expect(await client.forward(create)).toBe('new');
    expect(send.mock.calls.slice(2)).toEqual([
      [{ action: 'targetConversations', id, search: 'foo', cursor: 'one', ...target }],
      [{ action: 'forwardTo', ...append }], [{ action: 'forwardTo', ...create }],
    ]);
  });

  it('never falls back to the delivery computer after an invalid selection or an uncertain receipt', async () => {
    const target = { deviceId, cwd: '/repo' };
    const draft = { id, threadId: 'one', message: 'reviewed', ...target };
    const sent = { deviceId, status: 'sent', threadId: 'one' };
    const send = vi.fn();
    const client = webhookClient(host, send);
    await expect(client.conversations(id, '', undefined, { ...target, deviceId: '' })).rejects.toThrow();
    await expect(client.forward({ ...draft, deviceId: 'bad' })).rejects.toThrow();
    await expect(client.forward({ ...draft, threadId: '' })).rejects.toThrow();
    await expect(client.forward({ ...draft, cwd: ' ' })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    for (const scope of [{ ...target, deviceId: id }, { ...target, cwd: '' }, {}]) {
      send.mockResolvedValueOnce({ status: 200, data: { conversations: [], ...scope } });
      await expect(client.conversations(id, '', undefined, target)).rejects.toThrow();
    }
    for (const data of [{ ...sent, deviceId: id }, { ...sent, threadId: 'two' }, {}, null]) {
      send.mockResolvedValueOnce({ status: 200, data });
      await expect(client.forward(draft)).rejects.toMatchObject({ key: 'client.webhooks.unknown' });
    }
    send.mockRejectedValueOnce(new Error('disconnected'));
    await expect(client.forward(draft)).rejects.toMatchObject({ key: 'client.webhooks.unknown' });
    expect(send).toHaveBeenCalledTimes(8);
    expect(send.mock.calls.every(([request]) => request.deviceId === deviceId)).toBe(true);
  });

  it('keeps the forwarding controls and recovery messages available offline in each released language', () => {
    const original = getLanguage();
    try {
      for (const locale of ['zh', 'en', 'ja', 'ru'] as const) {
        setLanguage(locale);
        for (const key of ['forwardProject', 'withoutProject', 'allProjects', 'chooseComputer', 'forwardOffline',
          'forwardLegacy', 'forwardPending', 'forwardScope', 'batch', 'selectPending', 'selectedCount',
          'referenceName', 'addToDraft', 'draftHint', 'draftAccess', 'batchLegacy', 'batchChanged',
          'draftFailed'] as const) {
          const name = `client.webhooks.${key}` as const;
          expect(t(name)).not.toBe(name);
          expect(t(name).trim()).not.toBe('');
        }
      }
    } finally {
      setLanguage(original);
    }
  });

  it('combines every account page and counts pending messages even outside the first page', async () => {
    const item = { id, deviceId, hookId: id, source: 'Dot', title: 't', message: 'm', createdAt: 'now', handled: true };
    const older = { ...item, id: deviceId, deviceId: id, handled: false };
    const send = vi.fn().mockResolvedValueOnce({ status: 200, data: { pending: 9 } })
      .mockResolvedValueOnce({ status: 200, data: { computers, hooks: [], messages: [item], nextCursor: id } })
      .mockResolvedValueOnce({ status: 200, data: { messages: [older] } });
    const client = webhookClient(host, send);
    await client.pending.refresh();
    expect(client.pending.snapshot()).toBe(9);
    expect((await client.snapshot()).messages).toEqual([item, older].map(({ id, handled }) => ({ id, handled })));
    expect(client.pending.snapshot()).toBe(1);
    expect(send.mock.calls).toEqual([[{ action: 'pending' }], [undefined], [{ action: 'older', id }]]);
  });

  it('rejects overlapping inbox pages before publishing duplicate selections or a pending count', async () => {
    const item = { id, deviceId, hookId: id, source: 'Dot', title: 't', message: 'm', createdAt: 'now', handled: false };
    const send = vi.fn().mockResolvedValueOnce({ status: 200, data: { pending: 1 } })
      .mockResolvedValueOnce({ status: 200, data: { computers, hooks: [], messages: [item], nextCursor: id } })
      .mockResolvedValueOnce({ status: 200, data: { messages: [item, { ...item, id: deviceId }] } });
    const client = webhookClient(host, send);
    await client.pending.refresh();
    await expect(client.snapshot()).rejects.toThrow();
    expect(client.pending.snapshot()).toBe(1);
  });

  it('does not follow a repeated cursor or trust unscoped snapshots on old servers', async () => {
    const item = { id, deviceId, hookId: id, source: 'Dot', title: 't', message: 'm', createdAt: 'now', handled: true };
    const send = vi.fn().mockResolvedValueOnce({ status: 200, data: { connected: true, hooks: [], messages: [] } })
      .mockResolvedValue({ status: 200, data: { computers, hooks: [], messages: [item], nextCursor: id } });
    const client = webhookClient(host, send);
    await expect(client.snapshot()).rejects.toThrow();
    await expect(client.snapshot()).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(3);
  });
});
