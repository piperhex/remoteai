import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { setGuiLanguage, uiText } from '../../../shared/localization/uiText';
import { useGuiLanguage } from '../../../shared/localization/useGuiLanguage';
import { CleanupPage } from '../../../shared/storage-cleanup/CleanupPage';
import { localCleanup } from '../../../shared/storage-cleanup/local';
import { translate, type Translate } from '../src/i18n';
import { ProxyHistoryCleanup } from '../src/pages/settings/ProxyHistoryCleanup';
import { RemoteAiHomeCard } from '../src/pages/settings/RemoteAiHomeCard';
import { PreviousHomesCleanup } from '../src/pages/settings/PreviousHomesCleanup';
import { CleanupSettingsCard } from '../src/pages/settings/CleanupSettingsCard';
import { applyThemeMode } from '../src/utils/themeMode';
import settingsStyles from '../src/pages/SettingsPage/index.module.less';
import 'antd/dist/reset.css';
import '../src/styles.css';

const params = new URLSearchParams(location.search);
const dark = params.has('dark');
applyThemeMode(dark ? 'dark' : 'light');
setGuiLanguage('zh');
Object.assign(window, { cleanupLanguage: setGuiLanguage });

function Harness() {
  const [open, setOpen] = useState(false);
  const language = useGuiLanguage();
  const t: Translate = (key, values) => translate(language, key, values);
  return <ConfigProvider theme={{ algorithm: [dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    theme.compactAlgorithm], token: {
      motion: false, fontFamily: '"DM Sans", "Microsoft YaHei UI", sans-serif',
    } }}><ApplicationTypography>
    <div className="app-shell" style={{ display: 'block', minHeight: '100vh' }}>
      <header style={{ padding: '16px 24px', borderBottom: '1px solid var(--line)' }}>
        Remote AI · {params.get('mode')}
      </header>
      {open ? <><CleanupPage service={localCleanup} t={uiText} onBack={() => setOpen(false)} />
          {params.has('proxy') && <ProxyHistoryCleanup t={t} />}
          {params.has('home') && <PreviousHomesCleanup t={t} />}</>
        : <div className={`${settingsStyles.styleScope} settings-page`} style={{ padding: 24 }}>
          {params.has('home') && <RemoteAiHomeCard t={t} />}
          <CleanupSettingsCard onOpen={() => setOpen(true)} /></div>}
    </div>
  </ApplicationTypography></ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
