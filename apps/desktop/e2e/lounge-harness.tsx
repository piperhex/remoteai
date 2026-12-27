import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { LoungePage } from '../../../shared/lounge/LoungePage';
import { BrowserNavigationProvider } from '../../../shared/browser/BrowserNavigationProvider';
import { BrowserPage } from '../../../shared/browser/BrowserPage';
import { RetainedView } from '../../../shared/RetainedView';
import { useDesktopLounge } from '../src/lounge/useDesktopLounge';
import { DashboardNavigation, type DashboardPage } from '../src/components/dashboard/DashboardNavigation';
import { translate, type Translate } from '../src/i18n';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import { useGuiLanguage } from '../../../shared/localization/useGuiLanguage';
import { applyThemeMode } from '../src/utils/themeMode';
import type { CloudAuthState } from '../src/types';
import { RemoteAssistance } from '../src/remoteAssistance/RemoteAssistance';
import { assistanceStore } from '../src/remoteAssistance/store';
import 'antd/dist/reset.css';
import '../src/styles.css';
import { DownloadsPage } from '../src/pages/DownloadsPage';
import { CloudAccountIdentity } from '../src/components/dashboard/CloudAccountIdentity';
import { CloudAccountMenu } from '../src/components/dashboard/CloudAccountMenu';
import { CloudAccountModal } from '../src/components/modals/CloudAccountModal';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { DiscoveryReferenceProvider } from '../../../shared/chat/DiscoveryReferences';

const parameters = new URLSearchParams(location.search);
const dark = parameters.has('dark');
applyThemeMode(dark ? 'dark' : 'light');
setGuiLanguage('zh');
declare global { interface Window { loungeFixture: {
  controller: ReturnType<typeof useDesktopLounge>['controller'];
  setLanguage: typeof setGuiLanguage; setTheme: (mode: 'light' | 'dark') => void;
} } }
const auth: CloudAuthState = { enabled: true, authenticated: true, baseUrl: 'https://lounge.test',
  userEmail: parameters.get('account') ?? 'alice@example.test', userId: 'alice',
  lastSyncAt: null, sessionExpired: false };

function Fixture() {
  const [themeMode, setThemeMode] = useState(dark ? 'dark' : 'light');
  const language = useGuiLanguage();
  const [page, setPage] = useState<DashboardPage>('accounts');
  const browser = page === 'browser';
  const lounge = useDesktopLounge(auth);
  window.loungeFixture = { controller: lounge.controller, setLanguage: setGuiLanguage,
    setTheme: mode => { applyThemeMode(mode); setThemeMode(mode); } };
  const [accountOpen, setAccountOpen] = useState(false);
  const t: Translate = (key, values) => translate(language, key, values);
  return <ConfigProvider theme={{ algorithm: [themeMode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
    theme.compactAlgorithm] }}><ApplicationTypography>
    <DiscoveryReferenceProvider page={page} owner="alice" openChat={() => {}} report={() => {}}>
    <BrowserNavigationProvider onOpen={() => setPage('browser')}>
    <div className="app-shell sidebar-navigation-shell" style={{ gridTemplateRows: '38px 0 minmax(0, 1fr)' }}>
      <div className="window-titlebar" style={{ padding: 8 }}>Remote AI · {parameters.get('mode') ?? 'local'}
        <div className="window-titlebar-tools"><CloudAccountMenu email={auth.userEmail} user={lounge.state.user}
          authenticated loading={false} t={t} menu={{ items: [{ key: 'account', label: t('cloud.accountDetails') }],
            onClick: () => setAccountOpen(true) }} /></div></div>
      <aside className="app-sidebar"><div className="sidebar-brand">Remote AI</div>
        <DashboardNavigation page={page} onPageChange={setPage} loungeUnread={lounge.state.unread}
          loungeAvailable={auth.authenticated}
          variant="sidebar" t={(key, values) => translate(language, key, values)} />
      </aside>
      <main className={browser ? 'browser-desktop-main' : page === 'lounge' ? 'lounge-desktop-main' : undefined}>
        <RetainedView active={browser}>
          <BrowserPage language={language} active={browser} returnTo="lounge" onClose={() => setPage('lounge')} />
        </RetainedView>
        {page === 'lounge' || browser ? <LoungePage active={!browser} controller={lounge.controller}
          onAssistance={parameters.has('assistance') ? assistanceStore.request : undefined}
          mobile={parameters.has('mobile')} onBack={() => setPage('accounts')} />
        : page === 'downloads' ? <DownloadsPage auth={auth} />
          : page === 'settings' ? <div style={{ padding: 24 }}>
            <CloudAccountIdentity controller={lounge.controller} email={auth.userEmail ?? ''}
              onDetails={() => setAccountOpen(true)} /></div>
          : <div style={{ padding: 32 }} data-testid="other-page">{parameters.get('mode') ?? 'local'}</div>}</main>
    </div>
    </BrowserNavigationProvider>
    </DiscoveryReferenceProvider>
    {parameters.has('assistance') && <RemoteAssistance auth={auth} onLogin={() => {}} />}
    {accountOpen && <CloudAccountModal email={auth.userEmail} baseUrl={auth.baseUrl}
      loungeController={lounge.controller} changingPassword={false} onChangePassword={async () => true}
      onClose={() => setAccountOpen(false)} onOpenPasswordReset={() => {}} t={t} />}
  </ApplicationTypography></ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
