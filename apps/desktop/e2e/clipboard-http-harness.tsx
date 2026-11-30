import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { App, ConfigProvider, theme } from 'antd';
import { CopyButton } from '../../../shared/conversation/CopyButton';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { saveGlobalFontSize } from '../../../shared/appearance/fontSize';
import { useDesktopClipboard } from '../../../shared/remote-desktop/views/useDesktopClipboard';
import { DesktopClipboardPanel } from '../../../shared/remote-desktop/views/DesktopClipboardPanel';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import { setThemeMode } from '../../web/src/theme/preference';
import { AddAccountSheet } from '../../web/src/components/AddAccountSheet';
import { setActiveSession } from '../../web/src/api';
import { ExternalLinksFixture } from './external-links-fixture';
import '../../web/src/styles.css';
import '../src/styles.css';
import '../../../shared/remote-desktop/views/desktop.css';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'local';
const dark = params.has('dark');
setGuiLanguage('zh'); setThemeMode(dark ? 'dark' : 'light');
saveGlobalFontSize(Number(params.get('font') ?? 14));
if (params.has('account')) setActiveSession({ baseUrl: location.origin,
  accessToken: 'clipboard-test', refreshToken: 'clipboard-test', email: 'clipboard@example.invalid' });
const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 160;
const context = canvas.getContext('2d')!;
context.fillStyle = '#16775e'; context.fillRect(0, 0, 320, 160);
context.fillStyle = '#fff'; context.font = '24px sans-serif'; context.fillText('Remote AI', 36, 86);
const content = { format: 'image' as const, data: canvas.toDataURL().split(',')[1] };
const clipboard = { read: async () => content, write: async (value: unknown) => {
  document.body.dataset.pasted = JSON.stringify(value);
}, copy: async () => content,
  paste: async () => undefined };

function ClipboardHarness() {
  const state = useDesktopClipboard({ active: true, clipboard });
  const [account, setAccount] = useState(params.has('account'));
  return <main style={{ maxWidth: 800, margin: '32px auto', padding: 24 }}>
    <p>Remote AI · {mode} · HTTP</p>
    <p>用于验证复制的消息内容</p>
    <CopyButton text="用于验证复制的消息内容" showLabel />
    <textarea aria-label="检查粘贴结果" style={{ display: 'block', width: '100%', marginBlock: 20 }} />
    <div className="rd-root" data-embedded style={{ position: 'relative', minHeight: 540 }}>
      <DesktopClipboardPanel clipboard={state} />
    </div>
    <AddAccountSheet open={account} onClose={() => setAccount(false)} onAdded={async () => {
      document.body.dataset.accountImported = 'true';
    }} />
  </main>;
}
const algorithms = [dark ? theme.darkAlgorithm : theme.defaultAlgorithm];
if (mode !== 'web') algorithms.push(theme.compactAlgorithm);
const root = createRoot(document.getElementById('root')!);
window.addEventListener('clipboard-fixture-unmount', () => root.unmount(), { once: true });
root.render(<ConfigProvider theme={{ algorithm: algorithms }}>
  <ApplicationTypography><App>{params.has('links') ? <ExternalLinksFixture mode={mode} />
    : <ClipboardHarness />}</App></ApplicationTypography>
</ConfigProvider>);
