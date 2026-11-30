import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { setGuiLanguage, uiText } from '../../../shared/localization/uiText';
import { HostedNotificationCenter } from '../src/pages/codexGui/HostedNotificationCenter';
import { useNotificationNavigation } from '../src/pages/codexGui/useNotificationNavigation';
import { ComposerDictation } from '../src/pages/codexGui/ComposerDictation';
import { TotpFormModal } from '../src/components/totp/TotpFormModal';
import { translate } from '../src/i18n';

const params = new URLSearchParams(location.search);
const dark = params.has('dark');
setGuiLanguage('zh');
localStorage.setItem('codex-switch:global-font-size', params.get('font') || '14');
sessionStorage.setItem('codex-switch:hosted-web-api-key', 'notification-fixture-key');

function Fixture() {
  const [text, setText] = useState('');
  const [opened, setOpened] = useState(false);
  const [totp, setTotp] = useState(false);
  const target = useNotificationNavigation(() => setOpened(true));
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: [
    dark ? theme.darkAlgorithm : theme.defaultAlgorithm, theme.compactAlgorithm,
  ] }}><main style={{ minHeight: '100vh', padding: 24, boxSizing: 'border-box',
    background: dark ? '#151515' : '#faf8f4', color: dark ? '#eee' : '#222', fontFamily: 'sans-serif' }}>
    <h2>Remote AI</h2>
    <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
      <Button onClick={() => setTotp(true)}>{translate('zh', 'totp.add')}</Button>
      <ComposerDictation active disabled={false} onText={setText} onBusyChange={() => {}} />
    </div>
    <p>{uiText('client.hostedNotifications.inPage')}</p>
    <output data-testid="navigation">{opened ? target?.threadId : ''}</output>
    <output data-testid="dictation">{text}</output>
    <HostedNotificationCenter />
    <TotpFormModal open={totp} entry={null} onCancel={() => setTotp(false)} onSave={() => {}}
      t={(key, values) => translate('zh', key, values)} />
  </main></ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
