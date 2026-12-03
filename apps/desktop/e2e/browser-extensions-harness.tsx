import { ExtensionMarketContext } from '../../../shared/browser/extensions/market';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { BrowserPage } from '../../../shared/browser/BrowserPage';
import { BrowserClientContext, localBrowserClient } from '../../../shared/file-preview/workspace/browserClient';
import { browserEvent, type BrowserClient, type BrowserReply } from '../../../shared/browser/automation';
import type { BrowserExtension } from '../../../shared/browser/extensions/model';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { applyThemeColor, DEFAULT_THEME_COLOR } from '../../../shared/appearance/themeColor';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import { marketText } from '../../../shared/provider-market/i18n';
import '../src/styles.css';
import 'antd/dist/reset.css';
import { BrowserContents, ProviderBrowser } from '../../../shared/provider-market/ProviderBrowser';
import { NavigationBrowserSurface } from '../../../shared/browser/NavigationBrowserSurface';
import { useWebsiteTabs } from '../../../shared/file-preview/workspace/useWebsiteTabs';
import { useManagedBrowserTabs } from '../../../shared/file-preview/workspace/useManagedBrowserTabs';
import { BrowserNavigationProvider } from '../../../shared/browser/BrowserNavigationProvider';
import { useEffect } from 'react';

const params = new URLSearchParams(location.search), mode = params.get('mode') ?? 'web';
const dark = params.has('dark'), native = params.has('native'), language = params.has('en') ? 'en' : 'zh';
setGuiLanguage(language);
localStorage.setItem('codex-switch:global-font-size', params.get('font') ?? '14');
document.documentElement.dataset.theme = dark ? 'dark' : 'light';
applyThemeColor(DEFAULT_THEME_COLOR);
const t = marketText(language);
let entries: BrowserExtension[] = [{
  id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'Page marker', version: '1.0', enabled: true,
  pinned: false, popup: true, permissions: ['storage', 'http://127.0.0.1/*'],
}, {
  id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', name: 'A longer extension name to verify wrapping and toolbar layout',
  version: '2.0', enabled: false, pinned: false, popup: false, permissions: [],
}];
const client: BrowserClient = native ? { ...localBrowserClient, native: mode === 'local' } : {
  native: mode === 'local',
  subscribe: async callback => {
    const receive = (event: Event) => {
      const value = browserEvent((event as CustomEvent<{ method: string; params: object }>).detail);
      if (value) callback(value);
    };
    window.addEventListener('browser-harness-event', receive);
    return () => window.removeEventListener('browser-harness-event', receive);
  },
  browseFiles: async directory => {
    if (params.has('bridge')) {
      const reply = await fetch('http://127.0.0.1:1584/browse', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory, includeFiles: true }) });
      return reply.json();
    }
    return { directory, parent: directory ? '' : null, truncated: false,
      entries: directory ? [
        { name: 'Example extension', path: 'C:/Extensions/example', directory: true },
        { name: 'extension.zip', path: 'C:/Extensions/extension.zip', directory: false },
        { name: 'invalid.zip', path: 'invalid', directory: false },
      ] : [{ name: 'C:/', path: 'C:/', directory: true }] };
  },
  request: async input => {
    if (params.has('bridge')) {
      const reply = await fetch('http://127.0.0.1:1584/request', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      if (!reply.ok) throw new Error(await reply.text());
      return reply.json() as Promise<BrowserReply>;
    }
    if (input.command.action !== 'extensions') return { tabs: [] };
    const command = input.command.request;
    if (command.action === 'beginUpload') return { transfer: { token: 'test-transfer' } };
    if (command.action === 'writeUpload' || command.action === 'releaseTransfer') return {};
    if (command.action === 'discover') return { candidates: [{
      path: 'C:/Chrome/Default/Extensions/page-marker', profile: 'Default', name: 'Page marker',
      version: '1.0', permissions: ['storage', 'http://127.0.0.1/*'],
    }] };
    if (command.action === 'install' || command.action === 'finishUpload') {
      if (command.action === 'install' && command.path === 'invalid') throw new Error('market.extensionsInvalid');
      entries = [...entries, { id: 'cccccccccccccccccccccccccccccccc', name: 'Imported extension',
        version: '1.0', enabled: true, pinned: false, popup: true, permissions: [] }];
    }
    if (command.action === 'pin') entries = entries.map(entry => entry.id === command.id
      ? { ...entry, pinned: command.pinned } : entry);
    if (command.action === 'enable') entries = entries.map(entry => entry.id === command.id
      ? { ...entry, enabled: command.enabled } : entry);
    if (command.action === 'remove') entries = entries.filter(entry => entry.id !== command.id);
    return { supported: !params.has('unsupported'), entries };
  },
};
function HarnessBrowser() {
  const browser = useWebsiteTabs();
  useManagedBrowserTabs({ threadId: params.get('thread'), active: true, open: browser.adopt, close: browser.remove });
  useEffect(() => { browser.onNewTab(); }, []);
  if (params.get('entry') === 'provider') return <ProviderBrowser {...browser} open language={language}
    Surface={NavigationBrowserSurface} onClose={() => {}} />;
  if (params.get('entry') !== 'agentHub') return <BrowserPage language={language} />;
  return <section className="pm-browser browser-main-page" aria-label="AgentHub browser">
    <BrowserContents {...browser} open embedded language={language} Surface={NavigationBrowserSurface}
      fullscreen={false} toggleFullscreen={() => {}} onClose={() => {}} />
  </section>;
}
function Harness() {
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: [dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    ...(mode === 'web' ? [] : [theme.compactAlgorithm])] }}>
    <BrowserClientContext.Provider value={client}>
      <div style={{ height: '100dvh', display: 'flex', background: dark ? '#151b25' : '#f4f7fa',
        color: dark ? '#e5e9f0' : '#182230' }} aria-label={t('market.browserTitle')}>
        <ExtensionMarketContext.Provider value={params.get('market') ?? location.origin}>
          <BrowserNavigationProvider onOpen={() => {}}><HarnessBrowser /></BrowserNavigationProvider>
        </ExtensionMarketContext.Provider>
      </div>
    </BrowserClientContext.Provider>
  </ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
