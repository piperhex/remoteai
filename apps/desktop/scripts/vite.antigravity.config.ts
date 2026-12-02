import { defineConfig, mergeConfig } from 'vite';
import base from './vite.official-accounts.config';

export default mergeConfig(base, defineConfig({ cacheDir: '../../.codex-tmp/antigravity-vite', plugins: [{
  name: 'antigravity-test-transport', enforce: 'pre',
  transform(code, id) {
    const file = id.replaceAll('\\', '/').split('?')[0];
    if (file.endsWith('/shared/platform/localBackend.ts')) return code.replace(
      'if (isDesktopApp) return invokeTauri<T>(command, args);',
      `if (command === 'antigravity_account_request') {
        const { antigravityFixture } = await import('/e2e/antigravity-fixture.ts');
        return antigravityFixture.request(args.request);
      }
      if (isDesktopApp) return invokeTauri<T>(command, args);`);
    if (file.endsWith('/apps/desktop/src/demo.ts')) return code +
      `
if (new URLSearchParams(location.search).has('antigravityOnly')) DEMO_ACCOUNTS.length = 0;`;
    if (file.endsWith('/apps/desktop/src/components/dashboard/DashboardApp.tsx')) {
      return code.replace('page === "accounts" && hasLocalBackend', 'page === "accounts"');
    }
    if (file.endsWith('/apps/web/src/chat/useChat.ts')) return code
      .replace("const controller = { claudeAccounts: claudeFixture };", `
        import { antigravityFixture } from '/e2e/antigravity-fixture.ts';
        const controller = { claudeAccounts: claudeFixture, antigravityAccounts: antigravityFixture };`);
    if (file.endsWith('/e2e/official-accounts-remote.tsx')) return code
      .replaceAll('ClaudeAccountsPanel', 'AntigravityAccountsPanel')
      .replace("import { claudeFixture } from './official-accounts-fixture';",
        "import { antigravityFixture as claudeFixture } from './antigravity-fixture';");
    return undefined;
  },
}], server: { port: 1509, strictPort: true } }));
