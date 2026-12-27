import { describe, expect, it, vi } from 'vitest';
import { getLanguage, setLanguage, t } from '../../../../../shared/localization/browserClient';
import { operations, requestExample } from '../../../../../shared/webhooks/examples';
import { hookAddress, secureServer, settingsPath, webhookClient } from '../../../../../shared/webhooks/protocol';

const host = 'https://app.example.test/service';
const id = '00000000-0000-4000-8000-000000000001';
const key = 'whk_' + 'example'.padEnd(43, '0');

describe('Webhook client', () => {
  it('keeps the endpoint pinned to the signed-in service and selected device', async () => {
    expect(settingsPath(id)).toBe('/api/v1/devices/' + id + '/webhooks');
    expect(hookAddress(host + '/', id)).toBe(host + '/api/v1/webhooks/' + id);
    expect(hookAddress('https://codex.onepiper.cloud', id)).toBe('https://codex.onepiper.cloud/api/v1/webhooks/' + id);
    expect(() => settingsPath('../devices')).toThrow();
    expect(() => hookAddress(host, '?key=example')).toThrow();
    expect(secureServer('http://127.0.0.1:18080')).toBe(true);
    const send = vi.fn();
    for (const base of ['http://pc.example.test', 'http://localhost.example.test', 'file:///tmp',
      host + '?hint=1', host + '#login', 'https://user:pass@app.example.test']) {
      await expect(webhookClient(base, send).create('Dot')).rejects.toMatchObject({ key: 'client.webhooks.secure' });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('uses the public HTTPS gateway for new keys, rotation, stored hooks and all external examples', async () => {
    const publicBaseUrl = 'https://hooks.example.org:8443/relay/';
    const address = publicBaseUrl + 'api/v1/webhooks/' + id;
    const hook = { id, name: 'Dot', enabled: true, createdAt: 'today', lastUsedAt: null };
    for (const service of [host, 'https://admin.lan', 'http://127.0.0.1:8080']) {
      const transport = vi.fn().mockResolvedValueOnce({ status: 201, data: { id, key, publicBaseUrl } })
        .mockResolvedValueOnce({ status: 200, data: { id, key, publicBaseUrl } })
        .mockResolvedValueOnce({ status: 200, data: { hooks: [hook], messages: [], connected: true, publicBaseUrl } });
      const client = webhookClient(service, transport);
      expect(await client.create('Dot')).toEqual({ id, key, address });
      expect(await client.rotate(id)).toEqual({ id, key, address });
      const snapshot = await client.snapshot();
      expect(snapshot.hooks).toEqual([{ ...hook, address }]);
      for (const operation of operations) {
        const example = requestExample(snapshot.hooks[0].address!, operation.action);
        expect(example).toContain(address);
        expect(example).not.toContain(service);
        expect(example).not.toContain(key);
      }
      expect(transport.mock.calls).toEqual([
        [{ action: 'create', name: 'Dot' }], [{ action: 'rotate', id }], [undefined],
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
      const issued = await webhookClient(host, send).create('Dot');
      expect(issued.key).toBe(key);
      expect(issued.address).toBeUndefined();
    }
    const ipv6 = 'https://[2001:4860:4860::8888]';
    expect(hookAddress(ipv6, id)).toBe(ipv6 + '/api/v1/webhooks/' + id);
  });

  it('keeps the key out of snapshots and all copyable examples when switching languages', async () => {
    const transport = vi.fn().mockResolvedValueOnce({ status: 201, data: { id, key } })
      .mockResolvedValueOnce({ status: 200, data: { hooks: [], messages: [], connected: false } });
    const webhooks = webhookClient(host, transport);
    const issued = await webhooks.create('  Dot  ');
    expect(issued).toEqual({ id, key, address: host + '/api/v1/webhooks/' + id });
    expect(transport).toHaveBeenCalledWith({ action: 'create', name: 'Dot' });
    expect(JSON.stringify(await webhooks.snapshot())).not.toContain(key);
    const language = getLanguage();
    try {
      for (const locale of ['zh', 'en', 'ja', 'ru'] as const) {
        setLanguage(locale);
        expect(getLanguage()).toBe(locale);
        for (const operation of operations) {
          const example = requestExample(issued.address!, operation.action);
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

  it('rejects invalid credentials, mismatched records, and invalid destinations in replies', async () => {
    const send = vi.fn().mockResolvedValueOnce({ status: 201, data: { id, key: 'bad' } })
      .mockResolvedValueOnce({ status: 200, data: {
        id: '00000000-0000-4000-8000-000000000002', hookId: id, source: 'Dot', title: 'Review',
        message: 'body', createdAt: '2026-12-27T01:30:00Z', handled: false,
      } })
      .mockResolvedValueOnce({ status: 200, data: { conversations: [{ threadId: '../a', name: 'a' }] } });
    const webhooks = webhookClient(host, send);
    await expect(webhooks.create('Dot')).rejects.toThrow();
    await expect(webhooks.open(id)).rejects.toThrow();
    await expect(webhooks.conversations('')).rejects.toThrow();
  });
});
