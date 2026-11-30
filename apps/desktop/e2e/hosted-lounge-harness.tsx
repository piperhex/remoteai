import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { useDesktopLounge } from '../src/lounge/useDesktopLounge';
import { LoungePage } from '../../../shared/lounge/LoungePage';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import 'antd/dist/reset.css';
import '../src/styles.css';

const dark = new URLSearchParams(location.search).has('dark');
document.documentElement.dataset.theme = dark ? 'dark' : 'light';
setGuiLanguage('en');
sessionStorage.setItem('codex-switch:hosted-web-api-key', 'hosted-lounge-fixture-key');

function Fixture() {
  const { controller } = useDesktopLounge({ enabled: true, authenticated: true,
    baseUrl: 'https://lounge.fixture.invalid', userId: 'alice', userEmail: 'alice@example.test',
    lastSyncAt: null, sessionExpired: false });
  return <ConfigProvider theme={{ algorithm: [dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    theme.compactAlgorithm] }}><ApplicationTypography>
    <main className="lounge-desktop-main" style={{ height: '100vh', width: '100vw' }}>
      <LoungePage controller={controller} />
    </main>
  </ApplicationTypography></ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
