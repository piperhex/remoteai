import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

// Only this browser fixture intercepts IPC. Production builds never load this configuration.
export default mergeConfig(base, defineConfig({ cacheDir: '../../.codex-tmp/official-accounts-vite', plugins: [{
  name: 'official-accounts-fixture', enforce: 'pre',
  transform(code, id) {
    const file = id.replaceAll('\\', '/').split('?')[0];
    // Simulate the package query without switching the rest of the dashboard out of demo mode.
    if (file.endsWith('/ChatGptUpdateButton.tsx') || file.endsWith('/downloads/chatGptUpdate.ts')) {
      return code.replace(/from '[^']+\/platform\/localBackend'/, "from '/e2e/chatgpt-package-fixture.ts'");
    }
    if (file.endsWith('/shared/platform/localBackend.ts')) return code.replace(
      'if (isDesktopApp) return invokeTauri<T>(command, args);',
      `if (command === 'claude_account_request') {
        const { claudeFixture } = await import('/e2e/official-accounts-fixture.ts');
        return claudeFixture.request(args.request);
      }
      if (isDesktopApp) return invokeTauri<T>(command, args);`);
    if (file.endsWith('/apps/desktop/src/demo.ts')) return code + `
      DEMO_ACCOUNTS.push({ ...DEMO_ACCOUNTS[0], id: 'claude_' + 'a'.repeat(32), accountSource: 'claudeCode',
        email: 'claude@example.test', plan: 'Pro', active: false, official: false, note: '', expiresAt: null,
        autoSwitchEnabled: false,
        localProxyCompatible: false, directSwitchCompatible: true, usage: {} });`;
    if (file.endsWith('/apps/web/src/chat/webChatConnection.ts')) return `
      import { claudeFixture, createClaudeFixture } from '/e2e/official-accounts-fixture.ts';
      import { antigravityFixture, stoppedComputer } from '/e2e/antigravity-fixture.ts';
      const only = new URLSearchParams(location.search).has('antigravityOnly');
      const empty = { request: async () => [] };
      const controller = { claudeAccounts: only ? empty : claudeFixture, antigravityAccounts: antigravityFixture };
      const second = { claudeAccounts: only ? empty : createClaudeFixture('second@example.test'),
        antigravityAccounts: only ? stoppedComputer : empty };
      export function webChatConnection(session, deviceId, events) {
        const accounts = deviceId === 'second-pc' ? second : controller;
        return {
          capabilitiesKnown: true, start: events.ready, stop() {}, retryNow() {},
          request: (_method, body) => accounts[body.operation].request(body.request),
        };
      }`;
    return undefined;
  },
}], optimizeDeps: { force: true }, server: { port: 1498, strictPort: true } }));
