// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke, loadDreamSkinStatus, loadDreamSkinThemePreview } from '../../../api/backend';
import { setGuiLanguage, uiText } from '../../../../../../shared/localization/uiText';
import type { GuiSettingsAccounts, GuiSettingsClient } from '../../../../../../shared/remote-chat/guiSettings';
import { p2pFixture } from '../../../../../../shared/remote-chat/testing/p2pFixture';
import type { MappingReport, P2pSnapshot } from '../../../../../../shared/remote-chat/p2pSettings';
import { RemoteGuiSettingsDialog } from './RemoteGuiSettingsDialog';

vi.mock('../../../api/backend', () => ({
  invoke: vi.fn(), hasLocalBackend: true, isHostedWebApp: false,
  loadDreamSkinResourcesStatus: vi.fn().mockResolvedValue({ phase: 'unsupported', installed: false }),
  loadDreamSkinStatus: vi.fn().mockResolvedValue({ savedThemes: [{ id: 'local-skin', name: 'Local' }] }),
  loadDreamSkinThemePreview: vi.fn().mockResolvedValue('data:image/png;base64,preview'),
}));
vi.mock('../../../dreamSkinBuiltIns', () => ({ BUILT_IN_DREAM_SKIN_IDS: new Set(), BUILT_IN_DREAM_SKIN_THEMES: [] }));
vi.mock('../../../api/guiToolUpdates', async () => ({
  watchLocalGuiTool: (await import('../../../remoteChat/toolFeed.fixture')).initialAndUpdates,
}));
vi.mock('../../../../../../shared/platform/localBackend', async () => await import('../../../api/backend'));
vi.mock('../../../hooks/useLanguage', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));

const catalog: GuiSettingsAccounts = { accounts: [{ id: 'remote-account', email: 'remote@example.com',
  expiresAt: '', localProxyCompatible: true, usage: {} }], providers: [] };
const settings = { enabled: true, switchOnQuotaExhaustion: true, minimumRemainingPercent: 5,
  mode: 'sequential' as const, fallbackProviderId: null,
  accounts: [{ accountId: 'remote-account', enabled: true, priority: 10, thresholdPercent: 5 }] };
let root: Root;
let container: HTMLDivElement;
let client: GuiSettingsClient;
const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
  .find(element => element.textContent === name)!;
const footerButton = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.ant-modal-footer button')]
  .find(element => element.textContent?.replace(/\s/g, '') === name)!;
const render = () => act(async () => root.render(<RemoteGuiSettingsDialog client={client}
  privacyMode={false} onClose={() => {}} />));
const click = (element: HTMLElement) => act(async () => element.click());
const p2pControl = (label: string) => document.querySelector<HTMLElement>(
  '[role="region"][aria-label="P2P 直连"] ' + label,
)!;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }));
  const original = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => original(element));
  vi.mocked(loadDreamSkinStatus).mockClear();
  vi.mocked(loadDreamSkinThemePreview).mockClear();
  vi.mocked(invoke).mockReset();
  client = { home: { read: vi.fn(), change: vi.fn(), load: vi.fn(), mutate: vi.fn() }, accounts: vi.fn().mockResolvedValue(catalog),
    imageReuse: { read: vi.fn().mockResolvedValue(true), write: vi.fn(async (_scope, value: boolean) => value) },
    webSockets: { read: vi.fn().mockResolvedValue(false), write: vi.fn(async (_scope, value: boolean) => value) },
    webSocketIdleMinutes: { read: vi.fn().mockResolvedValue(5), write: vi.fn(async value => value) },
    p2p: { read: vi.fn(), mappings: vi.fn(), change: vi.fn() },
    images: { read: vi.fn(), write: vi.fn(), writeInput: vi.fn(), inputModels: vi.fn() },
    autoSwitch: { read: vi.fn().mockResolvedValue(settings), write: vi.fn().mockResolvedValue(settings) },
    codexConfig: { read: vi.fn(), models: vi.fn(), validate: vi.fn(), patch: vi.fn(), save: vi.fn() },
    context: { read: vi.fn(), write: vi.fn() }, systemPrompts: { read: vi.fn(), write: vi.fn() } };
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  setGuiLanguage('zh');
  vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear();
});

it('changes each proxy on the selected computer without writing local settings', async () => {
  await render();
  await click(tab(uiText('client.proxyWebSocket.tab')));
  const control = (scope: 'agentHub' | 'local') => document.querySelector<HTMLButtonElement>(
    `[role="switch"][aria-label="${uiText(`client.proxyWebSocket.${scope}`)}"]`,
  )!;
  const reuse = (scope: 'agentHub' | 'local') => document.querySelector<HTMLButtonElement>(
    `[role="switch"][aria-label="${uiText(`client.proxyImageReuse.${scope}`)}"]`,
  )!;
  expect(vi.mocked(client.imageReuse.read).mock.calls).toEqual([['agentHub'], ['local']]);
  expect(reuse('local').getAttribute('aria-checked')).toBe('true');
  await click(reuse('local'));
  expect(reuse('agentHub').getAttribute('aria-checked')).toBe('true');
  expect(reuse('local').getAttribute('aria-checked')).toBe('false');
  expect(client.imageReuse.write).toHaveBeenCalledExactlyOnceWith('local', false);
  expect(vi.mocked(client.webSockets.read).mock.calls).toEqual([['agentHub'], ['local']]);
  expect(client.webSocketIdleMinutes.read).not.toHaveBeenCalled();
  await click(control('agentHub'));
  const minutes = () => document.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
  expect(minutes()?.value).toBe('5');
  expect(control('agentHub').getAttribute('aria-checked')).toBe('true');
  expect(control('local').getAttribute('aria-checked')).toBe('false');
  await click(control('local'));
  await click(control('agentHub'));
  expect(minutes()).toBeNull();
  expect(client.webSocketIdleMinutes.read).toHaveBeenCalledTimes(1);
  expect(vi.mocked(client.webSockets.write).mock.calls).toEqual([['agentHub', true], ['local', true], ['agentHub', false]]);
  expect(invoke).not.toHaveBeenCalled();
  for (const language of ['en', 'ja', 'ru', 'zh'] as const) {
    await act(async () => setGuiLanguage(language));
    expect(control('local').getAttribute('aria-checked')).toBe('true');
    expect(control('agentHub').getAttribute('aria-checked')).toBe('false');
  }
});

it('ignores late local adapter results and keeps remote IP rules visible when the query fails', async () => {
  let finish!: (snapshot: P2pSnapshot) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise<P2pSnapshot>(resolve => { finish = resolve; }));
  const remote = p2pFixture(true);
  const settings = remote.edit({ kind: 'exclude', ip: '10.8.0.3', excluded: true });
  vi.mocked(client.p2p.read).mockResolvedValue({ settings, candidates: null });
  await render();
  expect(client.p2p.read).not.toHaveBeenCalled();
  await click(tab('P2P 直连'));
  expect(invoke).toHaveBeenCalledExactlyOnceWith('agent_hub_p2p_settings');
  await click(p2pControl('[aria-label="设置对象"] label:last-child input'));
  expect(client.p2p.read).toHaveBeenCalledTimes(1);
  await act(async () => finish(p2pFixture(false).read()));
  expect(document.body.textContent).not.toContain('192.168.1.7');
  expect(document.body.textContent).toContain('10.8.0.3');
  expect(document.body.textContent).toContain(uiText('client.p2p.queryError'));
  for (const language of ['en', 'ja', 'ru', 'zh'] as const) {
    await act(async () => setGuiLanguage(language));
    expect(document.body.textContent).toContain(uiText('client.p2p.family', {}, language));
    expect(document.body.textContent).toContain(uiText('client.p2p.queryError', {}, language));
  }
  expect(client.p2p.read).toHaveBeenCalledTimes(1);
});

it('ignores a late local server result after changing PCs and shows the remote exit without adapter data', async () => {
  const local = p2pFixture(false);
  const remote = p2pFixture(true);
  let finish!: (value: MappingReport) => void;
  vi.mocked(invoke).mockResolvedValueOnce(local.read()).mockReturnValueOnce(
    new Promise<MappingReport>(resolve => { finish = resolve; }));
  vi.mocked(client.p2p.read).mockResolvedValue({ settings: remote.read().settings, candidates: null });
  vi.mocked(client.p2p.mappings).mockResolvedValue(await remote.mappings());
  await render();
  await click(tab('P2P 直连'));
  expect(document.body.textContent).toContain(uiText('client.p2p.probing'));
  await click(p2pControl('[aria-label="设置对象"] label:last-child input'));
  expect(document.body.textContent).toContain('203.0.113.9');
  await act(async () => finish(await local.mappings()));
  expect(document.body.textContent).not.toContain('203.0.113.8');
  expect(document.body.textContent).toContain('203.0.113.9');
  expect(document.body.textContent).toContain(uiText('client.p2p.queryError'));
  for (const language of ['en', 'ja', 'ru', 'zh'] as const) {
    await act(async () => setGuiLanguage(language));
    expect(document.body.textContent).toContain(uiText('client.p2p.exit', {}, language));
    expect(document.body.textContent).not.toContain('client.p2p.');
  }
  expect(client.p2p.mappings).toHaveBeenCalledTimes(1);
});

it('allows retrying an unsupported remote read and preserves switches if saving fails', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(p2pFixture(false).read());
  vi.mocked(client.p2p.read).mockResolvedValueOnce(null as unknown as P2pSnapshot)
    .mockResolvedValue(p2pFixture(true).read());
  vi.mocked(client.p2p.change).mockRejectedValue(new Error('private-host-path'));
  await render();
  await click(tab('P2P 直连'));
  await click(p2pControl('[aria-label="设置对象"] label:last-child input'));
  expect(document.body.textContent).toContain(uiText('client.p2p.remoteError'));
  await click(p2pControl('[role="alert"] button'));
  const toggle = p2pControl('[role="switch"][aria-label="EasyTier"]');
  await click(toggle);
  expect(client.p2p.change).toHaveBeenCalledExactlyOnceWith({ kind: 'method', method: 'easyTier', enabled: false });
  expect(document.body.textContent).toContain(uiText('client.p2p.writeError'));
  expect(document.body.textContent).not.toContain('private-host-path');
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenCalledWith('agent_hub_p2p_mappings');
});

it('keeps one dialog while loading remote accounts and prevents saving an incomplete account catalog', async () => {
  let finish!: (value: GuiSettingsAccounts) => void;
  vi.mocked(client.accounts).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await render();
  const dialog = document.querySelector('[role="dialog"]');
  expect(footerButton('保存').disabled).toBe(true);
  await click(tab('界面'));
  expect(document.querySelector('[aria-label="字体预览"]')).not.toBeNull();
  await act(async () => finish(catalog));
  expect(document.querySelector('[role="dialog"]')).toBe(dialog);
  await click(tab('自动切号'));
  expect(document.body.textContent).toContain('remote@example.com');
  expect(footerButton('保存').disabled).toBe(false);
  await click(footerButton('保存'));
  expect(client.autoSwitch.write).toHaveBeenCalledExactlyOnceWith(settings);
  expect(invoke).not.toHaveBeenCalled();
});

it('saves the theme and skin on this PC even when the remote account settings are unavailable', async () => {
  vi.mocked(client.accounts).mockRejectedValue(new Error('offline'));
  vi.mocked(client.autoSwitch.read).mockRejectedValue(new Error('offline'));
  const option = (name: string) => [...document.querySelectorAll<HTMLElement>('.ant-segmented-item')]
    .find(element => element.textContent === name)!;
  await render();
  await click(tab(uiText('client.configLabels.theme')));
  await click(option(uiText('client.workspaceSettings.dark')));
  expect(JSON.parse(localStorage.getItem('codex-switch:gui-theme')!)).toEqual({ mode: 'dark', color: null });
  expect(loadDreamSkinStatus).not.toHaveBeenCalled();
  await click(tab(uiText('client.workspaceSettings.skinTab')));
  await click(option(uiText('client.configHelp.saved')));
  await click(document.querySelector<HTMLButtonElement>('article button')!);
  expect(loadDreamSkinThemePreview).toHaveBeenCalledWith('local-skin');
  expect(JSON.parse(localStorage.getItem('codex-switch:gui-skin')!)).toMatchObject({
    mode: 'custom', themeId: 'local-skin',
  });
  await click(footerButton('完成'));
  expect(client.autoSwitch.write).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it('keeps theme and background tabs distinct and updates their local scope hints on language changes', async () => {
  const panel = () => document.querySelector('.ant-tabs-tabpane-active')?.textContent;
  await render();
  for (const language of ['en', 'ja', 'ru', 'zh'] as const) {
    await act(async () => setGuiLanguage(language));
    const theme = uiText('client.configLabels.theme');
    const skin = uiText('client.workspaceSettings.skinTab');
    expect(skin).not.toBe(theme);
    await click(tab(theme));
    expect(panel()).toContain(uiText('client.workspaceSettings.themeScope'));
    await click(tab(skin));
    expect(panel()).toContain(uiText('client.workspaceSettings.skinScope'));
  }
  expect(client.autoSwitch.write).not.toHaveBeenCalled();
});

it('retains client preferences after a remote account failure and retries without exposing host errors', async () => {
  vi.mocked(client.accounts).mockRejectedValueOnce(new Error('private-host-path')).mockResolvedValueOnce(catalog);
  await render();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('暂时无法读取设置，请重试。');
  expect(document.body.textContent).not.toContain('private-host-path');
  expect(footerButton('保存').disabled).toBe(true);
  await click(tab('消息发送'));
  expect(document.body.textContent).toContain(uiText('client.localAgent.enabled'));
  expect(invoke).toHaveBeenCalledExactlyOnceWith('agent_hub_local_agents');
  vi.mocked(invoke).mockClear();
  await click(tab('自动切号'));
  const retry = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(element => element.textContent?.replace(/\s/g, '') === '重试')!;
  await click(retry);
  expect(client.accounts).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain('remote@example.com');
  expect(footerButton('保存').disabled).toBe(false);
  expect(client.autoSwitch.write).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it('loads the selected host configuration on demand and never falls back to the local computer', async () => {
  const config = client.codexConfig;
  vi.mocked(config.models).mockResolvedValue([]);
  vi.mocked(config.read).mockRejectedValueOnce(new Error('client.workspaceActions.couldNotLoadSettingsPleaseTryAgain'))
    .mockResolvedValueOnce({ content: '', values: {}, revision: 'fresh', error: null });
  await render();
  expect(config.read).not.toHaveBeenCalled();
  await click(tab('Codex 配置'));
  expect(document.body.textContent).toContain('无法读取配置');
  const directory = document.querySelector<HTMLInputElement>('input[aria-label="配置目录"]')!;
  expect(directory.value).toBe('内置 Codex GUI');
  expect(directory.readOnly).toBe(true);
  const action = (name: string) => [...document.querySelectorAll('button')]
    .find(element => element.textContent === name)!;
  expect(action('编辑 config.toml').disabled).toBe(true);
  await click(action('重新读取'));
  expect(config.read).toHaveBeenCalledTimes(2);
  expect(action('编辑 config.toml').disabled).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  expect(client.home.read).not.toHaveBeenCalled();
  expect(client.autoSwitch.write).not.toHaveBeenCalled();
});

it('updates the Codex tab and locked home label without reloading the document on a language change', async () => {
  const config = client.codexConfig;
  vi.mocked(config.models).mockResolvedValue([]);
  vi.mocked(config.read).mockResolvedValue({ content: '', values: {}, revision: 'first', error: null });
  await render();
  await click(tab('Codex 配置'));
  const labels = { en: 'Codex Configuration', ru: 'Настройки Codex', ja: 'Codex 設定', zh: 'Codex 配置' };
  for (const language of ['en', 'ru', 'ja', 'zh'] as const) {
    await act(async () => setGuiLanguage(language));
    expect(tab(labels[language]).getAttribute('aria-selected')).toBe('true');
    const label = uiText('client.configEditor.configurationDirectory', {}, language);
    const directory = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    expect(directory.value).toBe(uiText('client.desktopMisc.builtInCodexGui', {}, language));
    expect(directory.readOnly).toBe(true);
  }
  expect(config.read).toHaveBeenCalledTimes(1);
  expect(config.patch).not.toHaveBeenCalled();
});

it('keeps the local agent switch off until its initiating computer confirms the save', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('disk error'))
    .mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await render();
  await click(tab('消息发送'));
  const toggle = [...document.querySelectorAll('label')]
    .find(node => node.textContent === uiText('client.localAgent.enabled'))!.control!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  for (let attempt = 0; attempt < 2; attempt++) {
    await click(toggle);
    expect(invoke).toHaveBeenLastCalledWith('agent_hub_local_agents', { enabled: true });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.body.textContent).toContain(uiText('client.messageQueue.saveError'));
    expect(document.body.textContent).not.toContain('disk error');
  }
  await click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(document.body.textContent).not.toContain(uiText('client.messageQueue.saveError'));
  expect(client.autoSwitch.write).not.toHaveBeenCalled();
});

it('ignores stale focus reads after saving and translates the setting without changing its value', async () => {
  let finish!: (enabled: boolean) => void;
  vi.mocked(invoke).mockResolvedValueOnce(false)
    .mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; })).mockResolvedValueOnce(true);
  await render();
  await click(tab('消息发送'));
  const focus = () => { window.dispatchEvent(new Event('focus')); };
  await act(async () => { focus(); focus(); });
  expect(invoke).toHaveBeenCalledTimes(2);
  const toggle = [...document.querySelectorAll('label')]
    .find(node => node.textContent === uiText('client.localAgent.enabled'))!.control!;
  await click(toggle);
  await act(async () => finish(false));
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  vi.mocked(invoke).mockRejectedValueOnce(new Error('temporary failure'));
  await act(async () => focus());
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  for (const locale of ['en', 'ja', 'ru', 'zh'] as const) {
    await act(async () => setGuiLanguage(locale));
    expect(document.body.textContent).toContain(uiText('client.localAgent.enabled', {}, locale));
    expect(document.body.textContent).toContain(uiText('client.localAgent.description', {}, locale));
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  }
  await click(tab('界面'));
  await act(async () => focus());
  expect(invoke).toHaveBeenCalledTimes(4);
});
