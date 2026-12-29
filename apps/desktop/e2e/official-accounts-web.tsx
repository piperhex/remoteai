import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { App } from 'antd';
import { AccountsPage } from '../../web/src/accounts/AccountsPage';
import { DownloadManagerPage } from '../../web/src/downloads/DownloadManagerPage';
import { downloadOwner } from '../../../shared/downloads/manager';
import { InstallerReadyPrompt } from '../../../shared/downloads/InstallerReadyPrompt';
import { WebLocaleProvider } from '../../web/src/i18n/WebLocaleProvider';
import { store } from '../../web/src/store';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { initializeTheme } from '../../web/src/theme/preference';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import { saveGlobalFontSize } from '../../../shared/appearance/fontSize';
import 'antd/dist/reset.css';
import 'antd-mobile/es/global';
import '../../web/src/styles.css';

initializeTheme(); setGuiLanguage('zh');
const params = new URLSearchParams(location.search);
const antigravityOnly = params.has('antigravityOnly');
saveGlobalFontSize(Number(params.get('font') || 14));
const session = { baseUrl: 'https://fixture.invalid', email: 'review@example.test', accessToken: 'mock', refreshToken: 'mock' };
store.dispatch({ type: 'data/refreshAll/fulfilled', payload: {
  accounts: params.has('claudeOnly') || antigravityOnly ? [] : [
    { id: 'mock-codex', email: 'codex@example.test', plan: 'plus', usage: {}, active: true },
  ],
  devices: [
    { deviceId: 'mock-pc', name: 'Work PC', platform: 'Windows', online: true, capabilities: ['account-usage'] },
    ...(params.has('twoDevices') ? [
      { deviceId: 'second-pc', name: antigravityOnly ? 'Home PC' : 'Laptop',
        platform: 'Windows', online: true, capabilities: ['account-usage'] },
    ] : []),
    ...(params.has('manyDevices') ? Array.from({ length: 24 }, (_, number) => ({
      deviceId: 'device-' + number, name: 'Device ' + (number + 1),
      platform: 'Windows', online: true, capabilities: ['account-usage'],
    })) : []),
  ],
} });
createRoot(document.getElementById('root')!).render(<Provider store={store}>
  <ApplicationTypography><WebLocaleProvider><App>
    <InstallerReadyPrompt owner={downloadOwner(session)} />
    {params.has('downloads') ? <DownloadManagerPage owner={downloadOwner(session)} onBack={() => history.back()} />
      : <AccountsPage session={session} />}
  </App></WebLocaleProvider></ApplicationTypography>
</Provider>);
