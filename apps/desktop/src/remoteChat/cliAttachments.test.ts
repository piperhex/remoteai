// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { ChatOperations } from './operations';
import { invoke } from '../api/backend';

vi.mock('../api/backend', async importOriginal => ({
  ...await importOriginal<typeof import('../api/backend')>(), invoke: vi.fn(async () => ({ ok: true })),
}));

it.each(['send', 'editMessage'])('checks CLI %s upload limits against the authenticated connection', async action => {
  vi.mocked(invoke).mockClear();
  const operations = new ChatOperations();
  const upload = { kind: 'file', name: 'report.md', path: '', data: Buffer.alloc(3 * 1024 * 1024).toString('base64') };
  const request = { kind: 'request' as const, method: 'request' as const, body: { operation: 'cliGui',
    request: { engine: action === 'send' ? 'gemini' : 'claude', action, text: 'updated', id: 'agent',
      messageId: '123', ...(action === 'editMessage' && { targetMessageId: 'old' }),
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
