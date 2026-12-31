// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '../api/backend';
import { DEMO_ACCOUNTS } from '../demo';
import { createGuiSettingsClient, GUI_SETTINGS_OPERATIONS } from '../../../../shared/remote-chat/guiSettings';
import { GUI_TOOL_OPERATIONS } from '../../../../shared/remote-chat/guiTools';
import { guiToolRequest } from './guiTools';

vi.mock('../api/backend', () => ({ invoke: vi.fn() }));
vi.mock('../pages/codexGui/session', () => ({ getGuiController: vi.fn() }));

beforeEach(() => { vi.mocked(invoke).mockReset(); });

it('exposes only account display fields and provider identifiers to the remote settings dialog', async () => {
  const account = { ...DEMO_ACCOUNTS[0],
    privateDetails: { password: 'secret', phoneNumber: 'private', totpSecret: 'otp' },
    usage: { ...DEMO_ACCOUNTS[0].usage, error: 'private-path', credits: { balance: 'secret' } } };
  const managed = { id: 'antigravity_' + '1'.repeat(32), name: 'Managed', fallbackModels: ['gemini-3.6-flash'] };
  vi.mocked(invoke).mockResolvedValueOnce([account]).mockResolvedValueOnce([
    { id: 'fallback', name: 'Fallback', apiKey: 'secret', baseUrl: 'private-url', fallbackModels: ['private'] },
    { ...managed, apiKey: 'secret', models: ['private'], baseUrl: 'private-url' },
  ]);
  const result = await guiToolRequest({ operation: 'guiSettingsAccounts' });
  expect(result).toEqual({ accounts: [{ id: account.id, email: account.email, expiresAt: account.expiresAt,
    localProxyCompatible: account.localProxyCompatible, usage: { primary: account.usage.primary ?? null,
      secondary: account.usage.secondary ?? null, apiExpiresAt: account.usage.apiExpiresAt } }],
    providers: [{ id: 'fallback', name: 'Fallback' }, managed] });
  expect(JSON.stringify(result)).not.toMatch(/secret|private|otp/);
});

it('routes every settings request through the selected authenticated connection and fixed host commands', async () => {
  const request = vi.fn(async (body: object) => guiToolRequest(body as Record<string, unknown>));
  const client = createGuiSettingsClient(request as <T>(body: object) => Promise<T>);
  const autoSwitch = { enabled: true, switchOnQuotaExhaustion: true, minimumRemainingPercent: 5,
    mode: 'sequential' as const, fallbackProviderId: 'fallback', accounts: [] };
  const prompts = { filterEnabled: false, filterRules: [], injectionEnabled: true,
    injectionPrompts: [{ name: 'Remote rule', text: 'Use remote settings', enabled: true }] };
  vi.mocked(invoke).mockResolvedValue({});
  await client.webSockets.read('agentHub');
  await client.webSockets.write('agentHub', true);
  await client.webSocketIdleMinutes.read();
  await client.webSocketIdleMinutes.write(12);
  await client.webSockets.read('local');
  await client.webSockets.write('local', false);
  await client.imageReuse.read('agentHub');
  await client.imageReuse.write('agentHub', false);
  await client.imageReuse.read('local');
  await client.imageReuse.write('local', true);
  await client.images.read();
  await client.images.write({ kind: 'account', id: 'art' });
  await client.images.write({ kind: 'chat' });
  await client.images.inputModels('vision');
  const selection = { kind: 'provider' as const, id: 'studio', model: 'vision-model' };
  await client.images.writeInput(selection);
  await client.images.write({ ...selection, model: 'draw-model' });
  await client.autoSwitch.read(); await client.autoSwitch.write(autoSwitch);
  await client.context.read(); await client.context.write('remote-model', 256_000);
  await client.context.write('remote-model', null);
  await client.systemPrompts.read(); await client.systemPrompts.write(prompts);
  const change = { kind: 'exclude' as const, ip: '2001:db8::5', excluded: true };
  await client.p2p.read(); await client.p2p.mappings(); await client.p2p.change(change);
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['proxy_websockets', { scope: 'agentHub' }],
    ['set_proxy_websockets', { scope: 'agentHub', enabled: true }],
    ['agent_hub_websocket_idle_minutes'],
    ['set_agent_hub_websocket_idle_minutes', { minutes: 12 }],
    ['proxy_websockets', { scope: 'local' }],
    ['set_proxy_websockets', { scope: 'local', enabled: false }],
    ['proxy_image_reuse', { scope: 'agentHub' }],
    ['set_proxy_image_reuse', { scope: 'agentHub', enabled: false }],
    ['proxy_image_reuse', { scope: 'local' }],
    ['set_proxy_image_reuse', { scope: 'local', enabled: true }],
    ['codex_gui_image_settings'],
    ['codex_gui_set_image_account', { selection: { kind: 'account', id: 'art' } }],
    ['codex_gui_set_image_account', { selection: { kind: 'chat' } }],
    ['codex_gui_image_input_models', { id: 'vision' }],
    ['codex_gui_set_image_input_account', { selection }],
    ['codex_gui_set_image_account', { selection: { ...selection, model: 'draw-model' } }],
    ['codex_gui_auto_switch_settings'], ['codex_gui_set_auto_switch_settings', { settings: autoSwitch }],
    ['codex_gui_model_context_settings'], ['codex_gui_set_model_context', { model: 'remote-model', capacity: 256_000 }],
    ['codex_gui_set_model_context', { model: 'remote-model', capacity: null }],
    ['codex_gui_system_prompt_settings'], ['codex_gui_set_system_prompt_settings', { settings: prompts }],
    ['agent_hub_p2p_settings'], ['agent_hub_p2p_mappings'], ['change_agent_hub_p2p', { change }],
  ]);
  for (const operation of GUI_SETTINGS_OPERATIONS) expect(GUI_TOOL_OPERATIONS.has(operation)).toBe(true);
});

it('rejects unrecognized proxy scopes and non-boolean values before dispatch', async () => {
  for (const minutes of [0, -1, 1.5, 61, '5', undefined, null]) {
    await expect(guiToolRequest({ operation: 'agentHubWebSocketIdleWrite', minutes })).rejects.toThrow();
  }
  await expect(guiToolRequest({ operation: 'proxyImageReuseRead', scope: 'other' })).rejects.toThrow();
  await expect(guiToolRequest({ operation: 'proxyImageReuseWrite', scope: 'local', enabled: 1 })).rejects.toThrow();
  await expect(guiToolRequest({ operation: 'proxyWebSocketsRead', scope: 'other' })).rejects.toThrow();
  await expect(guiToolRequest({ operation: 'proxyWebSocketsWrite', scope: 'local', enabled: 'true' }))
    .rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  await guiToolRequest({ operation: 'proxyWebSocketsWrite', scope: 'agentHub', enabled: false,
    command: 'write_file', path: 'untrusted' });
  expect(invoke).toHaveBeenCalledExactlyOnceWith('set_proxy_websockets', { scope: 'agentHub', enabled: false });
});

it('rejects invalid settings without accepting arbitrary command fields', async () => {
  vi.mocked(invoke).mockRejectedValue(new Error('Invalid settings'));
  await expect(guiToolRequest({ operation: 'guiModelContextWrite', command: 'write_file', path: 'private',
    model: '', capacity: -1 })).rejects.toThrow('Invalid settings');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('codex_gui_set_model_context', { model: '', capacity: -1 });
});
