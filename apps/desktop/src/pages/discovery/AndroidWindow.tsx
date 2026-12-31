import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { emit } from '@tauri-apps/api/event';
import en from 'antd/locale/en_US';
import zh from 'antd/locale/zh_CN';
import ru from 'antd/locale/ru_RU';
import ja from 'antd/locale/ja_JP';
import Detached from '../../../../../shared/android-display/windows/Detached';
import { detachedId } from '../../../../../shared/android-display/windows/route';
import { ApplicationTypography } from '../../../../../shared/appearance/ApplicationTypography';
import { installBrowserDefaultsGuard } from '../../../../../shared/browser/installBrowserDefaultsGuard';
import { isDesktopApp } from '../../../../../shared/platform/localBackend';
import { useLanguage } from '../../hooks/useLanguage';
import { useThemeColor } from '../../hooks/useThemeColor';
import { useThemeMode } from '../../hooks/useThemeMode';
import { nativeReader } from './androidWindows';
import 'antd/dist/reset.css';
import '../../styles.css';

const ignore = () => undefined;
const promptShown = (ticket: string) => {
  void emit('android-workspace-prompt-' + ticket).catch(ignore);
};

function AndroidWindow({ id }: { id: string }) {
  const { language } = useLanguage();
  const { mode } = useThemeMode();
  const { color } = useThemeColor(ignore);
  const base = mode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm;
  return <ConfigProvider locale={{ zh, en, ru, ja }[language]} theme={{
    algorithm: [base, theme.compactAlgorithm],
    token: { colorPrimary: color, borderRadius: 6, fontFamily: '"DM Sans", "Microsoft YaHei UI", sans-serif' },
  }}>
    <Detached id={id} read={nativeReader} promptShown={isDesktopApp ? promptShown : undefined} />
  </ConfigProvider>;
}

// Keep the dashboard, remote host, download workers and updater out of the drag shell.
const id = detachedId();
const root = document.getElementById('root');
if (id && root) {
  const stopGuard = installBrowserDefaultsGuard();
  if (import.meta.hot) import.meta.hot.dispose(stopGuard);
  createRoot(root).render(<StrictMode>
    <ApplicationTypography><AndroidWindow id={id} /></ApplicationTypography>
  </StrictMode>);
}
