import { defineConfig, mergeConfig } from 'vite';
import base from './vite.official-accounts.config';

export default mergeConfig(base, defineConfig({ cacheDir: '../../.codex-tmp/antigravity-vite', plugins: [{
  name: 'antigravity-test-transport', enforce: 'pre',
  transform(code, id) {
    const file = id.replaceAll('\\', '/').split('?')[0];
    if (file.endsWith('/shared/platform/localBackend.ts')) return code.replace(
      'if (isDesktopApp) return invokeTauri<T>(command, args);',
      `if (isDesktopApp && command === 'list_providers') {
        const { managedProviders } = await import('/e2e/antigravity-fixture.ts');
        return managedProviders();
      }
      if (command === 'antigravity_account_request') {
        if (new URLSearchParams(location.search).has('remoteAccounts')) {
          if (args.request.action !== 'list') throw new Error('Unexpected local account change');
          return [];
        }
        const { antigravityFixture } = await import('/e2e/antigravity-fixture.ts');
        return antigravityFixture.request(args.request);
      }
      if (isDesktopApp) return invokeTauri<T>(command, args);`);
    if (file.endsWith('/apps/desktop/src/demo.ts')) return code +
      `
const params = new URLSearchParams(location.search);
if (params.has('antigravityOnly')) DEMO_ACCOUNTS.length = 0;
for (const account of DEMO_ACCOUNTS) account.active = false;
localStorage.setItem('codex-switch:local-proxy-running', String(!params.has('proxyOff')));
localStorage.setItem('codex-switch:local-proxy-port', '18080');`;
    if (file.endsWith('/apps/desktop/src/components/dashboard/DashboardApp.tsx')) {
      return code.replace('page === "accounts" && hasLocalBackend', 'page === "accounts"');
    }
    if (file.endsWith('/remote/useGuiComputers.ts')) return code
      .replace('export function useGuiComputers(', 'function useDirectory(') + `
      export function useGuiComputers(options) {
        const directory = useDirectory(options);
        if (!new URLSearchParams(location.search).has('remoteAccounts')) return directory;
        const host = { deviceId: 'test-computer', name: 'Studio PC', platform: 'windows', online: true };
        return { ...directory, current: host, workspaceHost: host, devices: [host],
          identity: { baseUrl: 'https://fixture.invalid', userId: 'test' } };
      }`;
    if (file.endsWith('/remote/desktopChatConnection.ts')) return code
      .replace('export function desktopChatConnection(', 'function realConnection(') + `
      import { antigravityFixture } from '/e2e/antigravity-fixture.ts';
      export function desktopChatConnection(identity, id, events, target) {
        if (id !== 'test-computer') return realConnection(identity, id, events, target);
        return { capabilitiesKnown: true, start: events.ready, stop() {}, retryNow() {},
          request(method, body) {
            if (method !== 'request' || body.operation !== 'antigravityAccounts') throw new Error('Unexpected request');
            return antigravityFixture.request(body.request);
          } };
      }`;
    return undefined;
  },
}], server: { port: 1509, strictPort: true } }));
