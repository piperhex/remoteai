import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { saveGlobalFontSize } from '../../../shared/appearance/fontSize';
import { ConnectionAttempts } from '../../../shared/remote-chat/connectionAttempts';
import { applyThemeMode } from '../src/utils/themeMode';
import { MobileConnectionStatus } from '../src/pages/codexGui/MobileConnectionStatus';
import { connectionDetails } from '../src/remoteChat/connectionDetails';
import { mobileConnection } from '../src/remoteChat/mobileConnection';
import 'antd/dist/reset.css';
import '../src/styles.css';

const params = new URLSearchParams(location.search);
const dark = params.has('dark');
applyThemeMode(dark ? 'dark' : 'light');
saveGlobalFontSize(params.has('large') ? 20 : 14);
const attempts = new ConnectionAttempts();
const outage = params.has('outage');
attempts.setDirectPaths(outage ? [
  { id: 1, transport: 'both', state: 'retry' }, { id: 2, transport: 'both', state: 'retry' },
] : [{ id: 1, transport: 'rtc', state: 'connected', rttMs: 18 },
  { id: 2, transport: 'mesh', state: params.has('retry') ? 'retry' : 'connected', rttMs: 32 }]);

function Harness() {
  const [clicks, setClicks] = useState(0);
  useEffect(() => {
    connectionDetails.open('windows-edge-session', { name: 'Windows · Edge', platform: 'Windows' }, attempts);
    if (!params.has('single')) connectionDetails.open('pixel-9-session', { name: 'Pixel 9', platform: 'Android' });
    if (params.has('many')) for (let index = 1; index <= 5; index++) {
      const id = 'session-' + index;
      connectionDetails.open(id, { name: 'Device ' + index, platform: 'Windows' }, attempts);
      connectionDetails.update(id, { mode: 'direct' });
    }
    connectionDetails.update('pixel-9-session', { mode: 'relay' });
    connectionDetails.update('windows-edge-session', { mode: outage ? 'relay' : 'direct' });
    connectionDetails.traffic('windows-edge-session', { uploadBytes: 1024, downloadBytes: 1024 });
    connectionDetails.quota({ monthUsedBytes: 48 * 1024 ** 2, monthlyLimitBytes: 1024 ** 3,
      resetAt: '2026-10-01T00:00:00+08:00' }, false);
    mobileConnection.setConnected(true);
    let bytes = 2 * 1024 ** 2;
    const timer = setInterval(() => {
      bytes += 1024;
      connectionDetails.traffic('pixel-9-session', { uploadBytes: bytes, downloadBytes: 128 * 1024 });
    }, 250);
    return () => { clearInterval(timer); connectionDetails.reset(); mobileConnection.setConnected(false); };
  }, []);
  return <ApplicationTypography><ConfigProvider theme={{ algorithm:
    [dark ? theme.darkAlgorithm : theme.defaultAlgorithm, theme.compactAlgorithm] }}>
    <main style={{ margin: 40 }}>
    <div style={{ display: 'flex', justifyContent: 'flex-end' }}><MobileConnectionStatus /></div>
    <button onClick={() => setClicks(value => value + 1)}>界面响应检查 {clicks}</button>
    <button onClick={() => { connectionDetails.reset(); mobileConnection.setConnected(false); }}>断开测试设备</button>
  </main></ConfigProvider></ApplicationTypography>;
}

createRoot(document.getElementById('root')!).render(<Harness />);
