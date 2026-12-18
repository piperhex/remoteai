import { beforeEach, expect, it, vi } from 'vitest';
import { createGuiSettingsClient } from '../../../../shared/remote-chat/guiSettings';
import { invoke } from '../api/backend';
import { guiToolRequest } from './guiTools';

vi.mock('../api/backend', () => ({ invoke: vi.fn() }));
vi.mock('../pages/codexGui/session', () => ({ getGuiController: vi.fn() }));
beforeEach(() => { vi.mocked(invoke).mockReset().mockResolvedValue({}); });

it('never lets a remote peer select a Codex home, even when the request is tampered with', async () => {
  const send = <T>(body: object) => {
    expect(body).not.toHaveProperty('homeId');
    return guiToolRequest({ ...body, homeId: 'default', command: 'save_other_config',
      request: { homeId: 'custom', path: ['model_provider'] } }) as Promise<T>;
  };
  const api = createGuiSettingsClient(send).codexConfig;
  const content = 'model = "example"';
  const patch = { path: ['model'], value: 'example', expectedRevision: 'one' };
  await api.read();
  await api.models();
  await api.validate(content);
  await api.patch(patch);
  await api.save(content, 'two');
  await api.patch({ path: ['model'], value: null, expectedRevision: 'three' });
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['read_codex_config_document', { homeId: 'codex-gui' }],
    ['read_admin_model_names'],
    ['validate_codex_config_document', { content }],
    ['patch_codex_config_document', { homeId: 'codex-gui', request: patch }],
    ['save_codex_config_document', { homeId: 'codex-gui', request: { content, expectedRevision: 'two' } }],
    ['patch_codex_config_document', { homeId: 'codex-gui',
      request: { path: ['model'], value: null, expectedRevision: 'three' } }],
  ]);
});

it('rejects malformed configuration input before invoking a host command', async () => {
  for (const input of [
    { operation: 'guiCodexConfigValidate', content: 5 },
    { operation: 'guiCodexConfigSave', content: '' },
    { operation: 'guiCodexConfigPatch', path: [], value: 'a', expectedRevision: 'one' },
    { operation: 'guiCodexConfigPatch', path: ['model'], value: { key: null }, expectedRevision: 'one' },
  ]) await expect(guiToolRequest(input)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});
