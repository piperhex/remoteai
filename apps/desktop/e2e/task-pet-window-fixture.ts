/** Browser stand-in for the OS window and Tauri's labelled event transport. */
export function installPetWindowFixture() {
  if (location.protocol !== 'http:') return;
  const listeners = new Map<number, string>();
  const callbacks = new Map<number, (event: unknown) => void>();
  let sequence = 0;
  const channel = new BroadcastChannel('task-pet-window-fixture');
  const label = location.pathname === '/task-pet.html' ? 'task-pet' : 'main';
  const usageMode = new URLSearchParams(location.search).get('usageMode') ?? 'account';
  const fixture = { open: false, width: 210, height: 232, focused: false, usageReads: 0, usageRefreshes: 0 };
  const account = (id: string, active: boolean, group: string, autoSwitchEnabled = true) => {
    const remaining = fixture.usageRefreshes ? 77 : 82;
    const now = Math.floor(Date.now() / 1000);
    return { id, active, email: `${id}@example.test`, accountId: id, group, autoSwitchEnabled, usage: {
      primary: { remainingPercent: remaining, usedPercent: 100 - remaining,
        windowMinutes: fixture.usageRefreshes ? 10080 : 300, resetsAt: now + (fixture.usageRefreshes ? 5 * 86400 : 5400) },
      secondary: fixture.usageRefreshes ? undefined : { remainingPercent: 66, usedPercent: 34,
        windowMinutes: 10080, resetsAt: now + 86400 },
    } };
  };
  const tokenEntry = (id: string, tokens: number) => ({
    id, ts: Math.floor(Date.now() / 1000), accountId: id, accountEmail: `${id}@example.test`,
    provider: 'Official Codex', model: 'gpt-5-codex', inputTokens: tokens - 1000, outputTokens: 1000,
    cachedTokens: 0, totalTokens: tokens,
  });
  channel.onmessage = ({ data }) => {
    if (data.target !== label) return;
    for (const [id, event] of listeners) {
      if (event === data.event) callbacks.get(id)?.({ id, event, payload: data.payload });
    }
  };
  if (label === 'main') localStorage.setItem('codex-switch:language', 'zh');
  Object.assign(window, { petWindowFixture: fixture, __TAURI_EVENT_PLUGIN_INTERNALS__: {
    unregisterListener: (_event: string, id: number) => listeners.delete(id),
  }, __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label }, currentWebview: { label } },
    transformCallback: (fn: (event: unknown) => void) => { callbacks.set(++sequence, fn); return sequence; },
    unregisterCallback: (id: number) => { callbacks.delete(id); },
    invoke: async (cmd: string, args: { event: string; handler: number; eventId: number; target: {label: string};
      payload: unknown; open: boolean; expanded: boolean; size: number; usage?: boolean }) => {
      if (cmd === 'plugin:event|listen') { listeners.set(args.handler, args.event); return args.handler; }
      if (cmd === 'plugin:event|unlisten') { listeners.delete(args.eventId); return; }
      if (cmd === 'plugin:event|emit_to') {
        channel.postMessage({ event: args.event, payload: args.payload, target: args.target.label }); return;
      }
      if (cmd === 'set_task_pet_open') { fixture.open = args.open; return; }
      if (cmd === 'list_aggregate_apis') return [];
      if (cmd === 'codex_gui_take_notification_navigation') return null;
      if (cmd === 'codex_gui_account_selection') return { kind: 'account', id: 'demo-1' };
      if (cmd === 'focus_task_pet_main') { fixture.focused = true; return; }
      if (cmd === 'resize_task_pet_window') {
        const ratio = args.size / 100;
        fixture.width = args.expanded ? 328 : 26 + Math.max(args.usage ? 184 : 136, 70 * ratio);
        fixture.height = (args.expanded ? 320 : 72) + 76 * ratio + (args.usage ? 84 : 0);
        return;
      }
      if (label === 'task-pet') {
        if (cmd === 'list_accounts') {
          fixture.usageReads += 1;
          if (usageMode === 'concurrent') return [account('pet-demo', true, 'team'),
            account('pet-second', false, 'team'), account('pet-disabled', false, 'team', false),
            account('pet-excluded', false, 'other')];
          return [account('pet-demo', true, '')];
        }
        if (cmd === 'get_app_info') return {};
        if (cmd === 'list_providers') return usageMode === 'provider' ? [{ id: 'pet-provider', name: '测试服务商',
          model: 'gpt-5-codex', kind: 'custom', active: true, balancePlatform: 'newApi', modelTokenCosts: {} }] : [];
        if (cmd === 'get_local_proxy_status') return usageMode === 'concurrent'
          ? { concurrentAccountRoutingEnabled: true, concurrentAccountGroup: 'team' }
          : { concurrentAccountRoutingEnabled: false };
        if (cmd === 'get_quota_display_status') return usageMode === 'average' ? { enabled: true, average: {
          usage: { primary: { remainingPercent: 72, usedPercent: 28, windowMinutes: 300 },
            secondary: { remainingPercent: 55, usedPercent: 45, windowMinutes: 10080 } },
          primaryAccounts: 2, secondaryAccounts: 3, totalAccounts: 3, stale: true,
        } } : { enabled: false, average: null };
        if (cmd === 'query_provider_balance') return { apiUnlimited: true, apiUnit: 'USD',
          walletAmount: 24.5, walletUnit: 'USD', queriedAt: Math.floor(Date.now() / 1000) };
        if (cmd === 'list_provider_token_usage') return [{ providerId: 'pet-provider', provider: '测试服务商',
          todayTokens: 120000, totalTokens: 1800000 }];
        if (cmd === 'list_token_usage_entries_since') return usageMode === 'concurrent'
          ? [tokenEntry('pet-demo', 120000), tokenEntry('pet-second', 40000),
              tokenEntry('pet-disabled', 800000), tokenEntry('pet-excluded', 900000)] : [];
        if (cmd === 'fetch_reset_credits') return { credits: usageMode === 'noCredits' ? [] : [{}, {}] };
        if (cmd === 'refresh_usage') { fixture.usageRefreshes += 1; return; }
      }
      if (cmd === 'codex_gui_devices') return { identity: { baseUrl: 'https://fixture.test', userId: 'owner' },
        devices: [{ deviceId: 'office', name: 'Office', online: true, platform: 'windows' }] };
      const response = await fetch('/__codex_switch__/api/invoke', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: cmd, args }) });
      return (await response.json()).result;
    },
  } });
}
declare global {
  interface Window { petWindowFixture: { open: boolean; width: number; height: number; focused: boolean;
    usageReads: number; usageRefreshes: number } }
}
