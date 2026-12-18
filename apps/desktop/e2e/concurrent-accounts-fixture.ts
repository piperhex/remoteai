import { DEMO_ACCOUNTS } from '../src/demo';
import type { Provider } from '../src/types';
import type { GuiAccountsSnapshot } from '../../../shared/remote-chat/guiAccounts';
import type { UsageSummary } from '../../../shared/remote-chat/usage';
import type { GuiAutoSwitchSettings } from '../../../shared/conversation/autoSwitchSettings';
import { sidebarCodexThread } from './cli-gui-fixture';

export const accountThreads = [sidebarCodexThread,
  { ...sidebarCodexThread, id: 'second', name: '检查更新日志', preview: '检查更新日志' },
  { ...sidebarCodexThread, id: 'fallback', name: '整理接口文档', preview: '整理接口文档' }];

export const poolAccounts = ['alex', 'robin', 'disabled'].map((id, index) => ({
  ...DEMO_ACCOUNTS[0], id, active: index === 0, email: id + '@example.com', plan: index ? 'free' : 'pro',
  usage: { primary: { remainingPercent: 74 - index * 30, usedPercent: 26 + index * 30 } },
}));
export const poolProviders: Provider[] = ['backup', 'other'].map(id => ({
  id, name: id === 'backup' ? 'Team API' : 'Other API', kind: 'custom', group: '', baseUrl: 'https://example.com/v1',
  model: 'team-chat', models: [], modelReasoningEfforts: {}, modelContextWindows: {}, modelApiFormats: {},
  imageInputModels: [], imageInputModelsConfigured: false, modelSelectionControlledByCodex: true,
  fastModeEnabled: false, apiFormat: 'openaiResponses', active: false, autoSwitchEnabled: false,
  hasApiKey: true, supportsDirectSwitch: false, balanceQueryUsesApiKey: true, hasBalanceQueryToken: false,
  hasWalletQueryToken: false, hasWalletLoginCredentials: false,
}));

export const poolSnapshot = async (): Promise<GuiAccountsSnapshot> => ({
  running: true, selection: { kind: 'account', id: 'alex' },
  choices: [
    ...poolAccounts.map(account => ({ kind: 'account' as const, id: account.id, name: account.email,
      plan: account.plan, available: true, detail: account.plan,
      primaryRemainingPercent: account.usage.primary.remainingPercent, secondaryRemainingPercent: null })),
    ...poolProviders.map(provider => ({ kind: 'provider' as const, id: provider.id, name: provider.name,
      detail: provider.model, available: true })),
    { kind: 'aggregate', id: 'group', name: 'Pool', detail: 'group', available: true },
  ],
});

export const poolSettings: GuiAutoSwitchSettings = {
  enabled: true, mode: 'concurrent', switchOnQuotaExhaustion: true, minimumRemainingPercent: 0,
  fallbackProviderId: 'backup', accounts: [{ accountId: 'disabled', enabled: false, priority: 0, thresholdPercent: 0 }],
};

export function poolUsage(threadId?: string, settings = poolSettings): UsageSummary {
  const fallback = threadId === 'fallback';
  const second = threadId === 'second';
  return {
    totalTokens: second ? 34000 : 125000, estimatedCostUsd: second ? 1.8 : 4.5,
    primaryRemainingPercent: fallback ? null : second ? 42 : 74, primaryRemainingAggregated: false,
    providerEstimatedCost: fallback ? { amountUsd: 4.5, aggregated: false } : null,
    estimatedQuota: fallback ? undefined : second ? { remainingUsd: 8.4, capacityUsd: 20 }
      : { remainingUsd: 1503.35, capacityUsd: 2031.55 },
    concurrent: !settings.enabled ? undefined : { selection: fallback ? { kind: 'provider', id: 'backup' }
      : { kind: 'account', id: second ? 'robin' : 'alex' },
      disabledAccountIds: ['disabled'], fallbackProviderId: 'backup' },
  };
}
