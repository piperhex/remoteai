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

  it('keeps the key out of snapshots and all copyable examples when switching languages', async () => {
    const transport = vi.fn().mockResolvedValueOnce({ status: 201, data: { id, key } })
      .mockResolvedValueOnce({ status: 200, data: { hooks: [], messages: [], connected: false } });
    const webhooks = webhookClient(host, transport);
    const issued = await webhooks.create('  Dot  ');
    expect(issued).toEqual({ id, key });
    expect(transport).toHaveBeenCalledWith({ action: 'create', name: 'Dot' });
    expect(JSON.stringify(await webhooks.snapshot())).not.toContain(key);
    const language = getLanguage();
    try {
      for (const locale of ['zh', 'en', 'ja', 'ru'] as const) {
        setLanguage(locale);
        expect(getLanguage()).toBe(locale);
        for (const operation of operations) {
          const example = requestExample(webhooks.address(issued.id), operation.action);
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
