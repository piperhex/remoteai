// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { ChatOperations } from './operations';
import { invoke } from '../api/backend';

vi.mock('../api/backend', async importOriginal => ({
  ...await importOriginal<typeof import('../api/backend')>(), invoke: vi.fn(async () => ({ ok: true })),
}));

it('derives CLI upload provenance from the real session, even when the client claims a direct path', async () => {
  const operations = new ChatOperations();
  const upload = { kind: 'file', name: 'report.md', path: '', data: Buffer.alloc(3 * 1024 * 1024).toString('base64') };
  const request = { kind: 'request' as const, method: 'request' as const, body: { operation: 'cliGui',
    request: { engine: 'gemini', action: 'send', text: '', id: 'agent', messageId: '123',
      transferMode: 'direct', attachments: [upload] } } };
  expect((await operations.execute({ ...request, id: 'relay' }, 'relay')).error).toContain('2 MB');
  expect(invoke).not.toHaveBeenCalled();
  expect((await operations.execute({ ...request, id: 'direct' }, 'direct')).error).toBeUndefined();
  expect(invoke).toHaveBeenCalledWith('cli_gui_request', {
    request: expect.objectContaining({ transferMode: 'direct' }) });
  upload.data = 'aGk=';
  expect((await operations.execute({ ...request, id: 'small' }, 'relay')).error).toBeUndefined();
  expect(invoke).toHaveBeenLastCalledWith('cli_gui_request', {
    request: expect.objectContaining({ transferMode: 'relay' }) });
});
