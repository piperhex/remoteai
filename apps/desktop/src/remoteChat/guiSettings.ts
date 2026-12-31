import { invoke } from '../api/backend';
import { isAntigravityAccountId } from '../../../../shared/accounts/source';
import { agentHubCodexConfig } from '../api/codexConfig';
import type { ConfigValue } from '../../../../shared/codex-config/client';
import type { Account, Provider, UsageWindow } from '../types';
import { validWebSocketIdleMinutes, type GuiSettingsAccounts, type GuiSettingsUsage }
  from '../../../../shared/remote-chat/guiSettings';

function usageWindow(value?: UsageWindow | null): GuiSettingsUsage | null {
  return value ? { usedPercent: value.usedPercent, remainingPercent: value.remainingPercent,
    resetsAt: value.resetsAt, windowMinutes: value.windowMinutes } : null;
}

async function readAccounts(): Promise<GuiSettingsAccounts> {
  const [accounts, providers] = await Promise.all([
    invoke<Account[]>('list_accounts'), invoke<Provider[]>('list_providers'),
  ]);
  return {
    accounts: accounts.map(account => ({ id: account.id, email: account.email, expiresAt: account.expiresAt,
      localProxyCompatible: account.localProxyCompatible, usage: {
        primary: usageWindow(account.usage?.primary), secondary: usageWindow(account.usage?.secondary),
        apiExpiresAt: account.usage?.apiExpiresAt,
      } })),
    providers: providers.map(({ id, name, fallbackModels }) =>
      isAntigravityAccountId(id) && fallbackModels ? { id, name, fallbackModels } : { id, name }),
  };
}

function isConfigValue(value: unknown, depth = 0): value is ConfigValue {
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  // Match the maximum nesting accepted by the TOML document parser.
  if (depth >= 64 || !value || typeof value !== 'object') return false;
  return Object.values(value).every(child => isConfigValue(child, depth + 1));
}

function writeGuiConfig({ operation, content, expectedRevision, path, value }: Record<string, unknown>) {
  if (typeof expectedRevision === 'string' && expectedRevision) {
    if (operation === 'guiCodexConfigSave' && typeof content === 'string') {
      return agentHubCodexConfig.save(content, expectedRevision);
    }
    if (operation === 'guiCodexConfigPatch' && Array.isArray(path) && path.length > 0
      && path.every(key => typeof key === 'string') && (value === null || isConfigValue(value))) {
      return agentHubCodexConfig.patch({ path, value, expectedRevision });
    }
  }
  return Promise.reject(new Error('client.configEditor.couldNotSavePleaseTryAgain'));
}

/** The authenticated connection can access only these GUI settings, never arbitrary host commands. */
export function guiSettingsRequest(body: Record<string, unknown>): Promise<unknown> {
  switch (body.operation) {
    case 'agentHubWebSocketIdleRead': return invoke('agent_hub_websocket_idle_minutes');
    case 'agentHubWebSocketIdleWrite':
      if (!validWebSocketIdleMinutes(body.minutes)) {
        return Promise.reject(new Error('client.proxyWebSocket.idleInvalid'));
      }
      return invoke('set_agent_hub_websocket_idle_minutes', { minutes: body.minutes });
    case 'proxyImageReuseRead':
    case 'proxyImageReuseWrite':
    case 'proxyWebSocketsRead':
    case 'proxyWebSocketsWrite': {
      const { scope, enabled } = body;
      if (scope !== 'local' && scope !== 'agentHub') {
        return Promise.reject(new Error('client.workspaceActions.couldNotLoadSettingsPleaseTryAgain'));
      }
      if (body.operation === 'proxyImageReuseRead') return invoke('proxy_image_reuse', { scope });
      if (body.operation === 'proxyWebSocketsRead') return invoke('proxy_websockets', { scope });
      if (typeof enabled !== 'boolean') {
        return Promise.reject(new Error('client.configEditor.couldNotSavePleaseTryAgain'));
      }
      return invoke(body.operation === 'proxyImageReuseWrite' ? 'set_proxy_image_reuse' : 'set_proxy_websockets',
        { scope, enabled });
    }
    case 'guiP2pRead': return invoke('agent_hub_p2p_settings');
    case 'guiP2pMappings': return invoke('agent_hub_p2p_mappings');
    case 'guiP2pChange': return invoke('change_agent_hub_p2p', { change: body.change });
    case 'guiHomeRead': return invoke('agent_hub_home');
    case 'guiHomeChange': return invoke('change_agent_hub_home', { change: body.change });
    case 'guiSettingsAccounts': return readAccounts();
    case 'guiImageSettingsRead': return invoke('codex_gui_image_settings');
    case 'guiImageAccountWrite': return invoke('codex_gui_set_image_account', { selection: body.selection });
    case 'guiImageInputAccountWrite': return invoke('codex_gui_set_image_input_account', { selection: body.selection });
    case 'guiImageInputModelsRead': return invoke('codex_gui_image_input_models', { id: body.id });
    case 'guiAutoSwitchRead': return invoke('codex_gui_auto_switch_settings');
    case 'guiAutoSwitchWrite': return invoke('codex_gui_set_auto_switch_settings', { settings: body.settings });
    case 'guiModelContextRead': return invoke('codex_gui_model_context_settings');
    case 'guiModelContextWrite':
      return invoke('codex_gui_set_model_context', { model: body.model, capacity: body.capacity });
    case 'guiSystemPromptsRead': return invoke('codex_gui_system_prompt_settings');
    case 'guiSystemPromptsWrite': return invoke('codex_gui_set_system_prompt_settings', { settings: body.settings });
    case 'guiCodexConfigRead': return agentHubCodexConfig.read();
    case 'guiCodexConfigModels': return agentHubCodexConfig.models();
    case 'guiCodexConfigValidate': return typeof body.content === 'string'
      ? agentHubCodexConfig.validate(body.content)
      : Promise.reject(new Error('client.configHelp.checkTheConfiguration'));
    case 'guiCodexConfigPatch':
    case 'guiCodexConfigSave': return writeGuiConfig(body);
    default: return Promise.reject(new Error('client.workspaceActions.couldNotLoadSettingsPleaseTryAgain'));
  }
}
