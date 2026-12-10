import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { App, ConfigProvider, theme } from 'antd';
import { WebsitePreview } from '../../../../../shared/file-preview/workspace/WebsitePreview';
import { useWebsiteTabs } from '../../../../../shared/file-preview/workspace/useWebsiteTabs';
import { MessageLink } from '../../../../../shared/conversation/MessageLink';
import { NavigationBrowserHomeContext, NavigationBrowserSurface }
  from '../../../../../shared/browser/NavigationBrowserSurface';
import { marketText } from '../../../../../shared/provider-market/i18n';
import { createBrowserTab } from '../../../../../shared/provider-market/browserState';
import { writeHostedWebApiKey } from '../../../../../shared/platform/hostedWebCredentials';
import { ApplicationTypography } from '../../../../../shared/appearance/ApplicationTypography';
import { saveGlobalFontSize } from '../../../../../shared/appearance/fontSize';
import { setGuiLanguage } from '../../../../../shared/localization/uiText';
import { applyThemeMode } from '../../../src/utils/themeMode';
import { DEFAULT_THEME_COLOR } from '../../../../../shared/appearance/themeColor';
import workspaceStyles from '../../../../../shared/conversation/DetailsWorkspace.module.less';
import '../../../src/styles.css';

const options = new URLSearchParams(location.search);
const language = options.get('lang') === 'zh' ? 'zh' : 'en';
const dark = options.get('theme') === 'dark';
const external = 'https://example.test/documentation';
const home = options.has('home');
saveGlobalFontSize(Number(options.get('font')) || 14); setGuiLanguage(language);
applyThemeMode(dark ? 'dark' : 'light');
writeHostedWebApiKey('fixture-key');

function Fixture() {
  const browser = useWebsiteTabs();
  useEffect(() => { browser.open(external); }, [browser.open]);
  const tabs = options.has('headers') ? browser.tabs.map(tab => ({ ...tab, headers: { 'X-Fixture': 'value' } }))
    : browser.tabs;
  return <ApplicationTypography><ConfigProvider theme={{
    algorithm: [dark ? theme.darkAlgorithm : theme.defaultAlgorithm, theme.compactAlgorithm],
    token: { colorPrimary: DEFAULT_THEME_COLOR, borderRadius: 6,
      fontFamily: '"DM Sans", "Microsoft YaHei UI", sans-serif' },
  }}><App><main className={workspaceStyles.host}
    style={{ height: '100vh', display: 'flex', flexDirection: 'column', padding: 24, gap: 16, fontSize: 'inherit' }}>
    <section style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
      <strong>Remote AI</strong><MessageLink href={external}>example.test/documentation</MessageLink>
    </section>
    {home ? <section className="pm-browser" style={{ flex: 1, width: '100%' }}>
      <NavigationBrowserHomeContext.Provider value="/browser-home/site/fixture/index.html">
        <NavigationBrowserSurface tab={createBrowserTab()} active command={null} t={marketText(language)}
          onNavigate={() => {}} onPopup={() => {}} />
      </NavigationBrowserHomeContext.Provider>
    </section> : <WebsitePreview browser={{ ...browser, tabs }} active resizing={false} expanded={false}
      toggleExpanded={() => {}} onClose={() => {}} />}
  </main></App></ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
