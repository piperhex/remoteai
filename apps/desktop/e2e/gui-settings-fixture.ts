import { GUI_SETTINGS_OPERATIONS, type GuiSettingsAccounts, type GuiSystemPromptSettings, type HomeLocations,
  type ModelContextSettings } from '../../../shared/remote-chat/guiSettings';
import type { GuiAutoSwitchSettings } from '../../../shared/conversation/autoSwitchSettings';
import { demoGuiConfig } from './gui-config-fixture';
import { imageSettingsStore } from '../../../shared/remote-chat/testing/imageSettingsFixture';
import type { ImageSelection } from '../../../shared/remote-chat/imageChoices';

const images = imageSettingsStore();
const imageReuse = { agentHub: true, local: true };
const webSockets = { agentHub: true, local: true };
let idleMinutes = 5;

const accounts: GuiSettingsAccounts = {
  accounts: [{ id: 'first', email: 'remote@example.com', expiresAt: '2027-02-28', localProxyCompatible: true,
    usage: { primary: { usedPercent: 21, remainingPercent: 79 }, secondary: null } },
  { id: 'second', email: 'backup@example.com', expiresAt: '', localProxyCompatible: true,
    usage: { primary: { usedPercent: 0, remainingPercent: 100 }, secondary: null } }],
  providers: [{ id: 'remote-provider', name: 'Remote Provider' }],
};
let autoSwitch: GuiAutoSwitchSettings = { enabled: true, switchOnQuotaExhaustion: true,
  minimumRemainingPercent: 0, mode: 'sequential', fallbackProviderId: null, accounts: [] };
let prompts: GuiSystemPromptSettings = { filterEnabled: false, filterRules: [], injectionEnabled: false,
  injectionPrompts: [{ name: '远程工作规则', text: '优先检查项目中的说明。', enabled: true }] };
const context: ModelContextSettings = { defaults: { 'remote-model': 128_000 }, overrides: {} };

const home: HomeLocations = { current: 'D:/AgentHub/.codex', history: [
  { id: 'previous:fixture', path: 'C:/Users/demo/AppData/Roaming/dev.codex.switch/.codex' },
], pending: null, failed: false };

export function demoGuiSettings(input: Record<string, unknown>) {
  if (!GUI_SETTINGS_OPERATIONS.has(String(input.operation))) return undefined;
  if (String(input.operation).startsWith('guiCodexConfig')) return { value: demoGuiConfig(input) };
  switch (input.operation) {
    case 'agentHubWebSocketIdleRead': return { value: idleMinutes };
    case 'agentHubWebSocketIdleWrite':
      if (!webSockets.agentHub || typeof input.minutes !== 'number') return undefined;
      idleMinutes = input.minutes;
      return { value: idleMinutes };
    case 'proxyImageReuseRead':
    case 'proxyImageReuseWrite':
    case 'proxyWebSocketsRead':
    case 'proxyWebSocketsWrite': {
      if (input.scope !== 'local' && input.scope !== 'agentHub') return undefined;
      const flags = input.operation.startsWith('proxyImageReuse') ? imageReuse : webSockets;
      if (input.operation.endsWith('Write') && typeof input.enabled === 'boolean') {
        flags[input.scope] = input.enabled;
      }
      return { value: flags[input.scope] };
    }
    case 'guiHomeRead': return { value: home };
    case 'guiHomeChange': home.pending = input.change as HomeLocations['pending']; return { value: home };
    case 'guiSettingsAccounts': return { value: accounts };
    case 'guiImageSettingsRead': return { value: images.read() };
    case 'guiImageAccountWrite': return { value: images.write(input.selection as ImageSelection) };
    case 'guiImageInputAccountWrite': return { value: images.writeInput(input.selection as ImageSelection) };
    case 'guiImageInputModelsRead': return { value: images.inputModels(String(input.id)) };
    case 'guiAutoSwitchRead': return { value: autoSwitch };
    case 'guiAutoSwitchWrite': autoSwitch = input.settings as GuiAutoSwitchSettings; return { value: autoSwitch };
    case 'guiModelContextRead': return { value: { ...context, usingCachedDefaults: false } };
    case 'guiModelContextWrite':
      if (input.capacity === null) delete context.overrides[String(input.model)];
      else context.overrides[String(input.model)] = Number(input.capacity);
      return { value: context };
    case 'guiSystemPromptsRead': return { value: prompts };
    case 'guiSystemPromptsWrite': prompts = input.settings as GuiSystemPromptSettings; return { value: prompts };
  }
}
