// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '../api/backend';
import { guiApi } from '../../../../shared/conversation/api';
import { ChatOperations } from './operations';
import { ConversationToolClient } from './conversationToolClient';

vi.mock('../api/backend', () => ({
  hasLocalBackend: true, isDesktopApp: true, isHostedWebApp: false, invoke: vi.fn(),
}));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { connect: vi.fn(), request: vi.fn() } }));
afterEach(() => vi.resetAllMocks());

const identity = { baseUrl: 'https://cloud.invalid', userId: 'alice' };
const deviceId = '00000000-0000-4000-8000-000000000001';
const target = { deviceId, identity, cwd: 'C:/work' };
const project = { target, session: '00000000-0000-4000-8000-000000000002', name: 'project_edit',
  arguments: { path: 'test.txt', oldText: 'old', text: 'edited', revision: 'before' } };
const params = { name: 'agent_project_call', arguments: project };
const request = (id: string, body: object) => ({ kind: 'request' as const, method: 'request' as const, id, body });

it('delivers MCP responses through the project channel and deduplicates even a late write retry', async () => {
  const host = new ChatOperations();
  const result = { isError: false, content: [{ type: 'text', text: '{"revision":"after"}' }] };
  vi.mocked(invoke).mockResolvedValueOnce(result);
  const client = new ConversationToolClient((user, pc, events) => {
    expect(user).toEqual(identity);
    expect(pc).toBe(deviceId);
    return { start: () => events.ready(), stop: vi.fn(),
      request: async <T,>(method: string, body?: unknown) => {
        const reply = await host.execute({ kind: 'request', id: method,
          method: method as 'request' | 'connect', body });
        expect(reply.error).toBeUndefined();
        return reply.data as T;
      } };
  }, async () => true);
  await expect(client.request({ params, identity, deviceId, id: 'tool', expiresAt: Date.now() + 10_000 }))
    .resolves.toEqual(result);
  const duplicate = request('request', { operation: 'agentProjectTool', params });
  expect((await host.execute(duplicate)).data).toEqual({ ok: true, value: result });
  await expect(host.execute(request('request', { operation: 'agentProjectTool',
    params: { ...params, arguments: { ...project, name: 'project_write' } } }))).rejects.toThrow('Request id reused');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('agent_project_tool', { request: project });
  expect(guiApi.connect).not.toHaveBeenCalled();
  expect(guiApi.request).not.toHaveBeenCalled();
  client.close();
  host.release();
});

it('keeps a Windows editor write bound to the authenticated project device', async () => {
  const host = new ChatOperations();
  vi.mocked(invoke).mockResolvedValue(identity);
  const value = { path: 'C:/work/test.txt', revision: 'after' };
  vi.mocked(guiApi.request).mockResolvedValueOnce(value);
  const input = { operation: 'projectFileWrite', cwd: target.cwd, path: value.path,
    text: 'edited', revision: 'before' };
  const body = { operation: 'agentProjectUi', deviceId, identity, input };
  const result = await Promise.all([host.execute(request('save', body)), host.execute(request('save', body))]);
  expect(result[0].data).toEqual(value);
  expect(result[1]).toEqual(result[0]);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('agent_project_identity', { expected: deviceId });
  expect(guiApi.request).toHaveBeenCalledExactlyOnceWith(input);
  const invalid = [{ ...body, identity: { ...identity, userId: 'bob' } }, { ...body, input: body },
    { operation: 'agentProjectTool', params: { ...params, name: 'gui_send_message' } }];
  for (const [index, attempt] of invalid.entries()) {
    expect((await host.execute(request(String(index), attempt))).error).toBeTruthy();
  }
  expect(guiApi.request).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledTimes(2);
  host.release();
});
