import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatTokenSummary } from '../../web/src/chat/ChatTokenSummary';
import { GuiToolUpdates, TOOL_UNWATCH, TOOL_WATCH, withGuiToolWatch } from '../../../shared/remote-chat/toolUpdates';
import { TOKEN_SUMMARY_OPERATION } from '../../../shared/remote-chat/tokenSummary';
import { encodeTokenSummary } from '../../../shared/remote-chat/tokenSummaryCodec';
import { demoTokenSummary } from './demo-token-summary';
import { officialUsageFixture } from './official-usage-fixture';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { ConfigProvider, theme } from 'antd';
import { setThemeMode } from '../../web/src/theme/preference';
import '../../web/src/styles.css';
import '../../../shared/remote-chat/views/chat.css';
import './token-native-observer';

let reads = 0;
Object.assign(window, { remoteReadCount: () => reads });
const read = async (weeks = 2) => {
  reads++;
  if ('__TAURI_INTERNALS__' in window) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('probe_shared_read');
  } else await fetch(`/token-remote-fixture?weeks=${weeks}`);
  return { ...demoTokenSummary({ weeks }), officialUsage: officialUsageFixture(), refreshSeconds: 1 };
};

declare global {
  interface Window {
    tokenHost: { stats(): { active: number[]; started: number; stopped: number }; push(name: string): void };
  }
}

// Exercise the production remote subscription client. The native lifecycle probe retains its own transport.
if (new URLSearchParams(location.search).has('updates')) {
  const subscriptions = new Map<string, number>();
  let started = 0, stopped = 0;
  const updates = new GuiToolUpdates(async ({ operation, watchId, input }) => {
    if (typeof watchId !== 'string') throw new Error('Missing watch ID');
    if (operation === TOOL_UNWATCH) {
      if (subscriptions.delete(watchId)) stopped++;
      return { watching: false };
    }
    const request = input as { operation: string; weeks: number };
    if (operation !== TOOL_WATCH || request.operation !== TOKEN_SUMMARY_OPERATION) throw new Error('Unexpected request');
    started++;
    subscriptions.set(watchId, request.weeks);
    send(watchId, request.weeks);
    return { watching: true };
  });
  function send(watchId: string, weeks: number, name?: string) {
    const data = demoTokenSummary({ weeks });
    if (name) data.rankings.accounts = [[name, 300000]];
    updates.receive({ watchId, data: encodeTokenSummary({ ...data, officialUsage: officialUsageFixture() }) });
  }
  updates.setConnected(true);
  withGuiToolWatch(read, updates.watch);
  window.tokenHost = {
    stats: () => ({ active: [...subscriptions.values()], started, stopped }),
    push: name => subscriptions.forEach((weeks, id) => send(id, weeks, name)),
  };
}

function Harness() {
  const [open, setOpen] = useState(false);
  return <><button onClick={() => setOpen(true)}>Open summary</button>
    {open && <ChatTokenSummary read={read} ready scope="token-lifecycle:account:computer"
      deviceName="Test computer" onClose={() => setOpen(false)} />}</>;
}
const dark = new URLSearchParams(location.search).has('dark');
setThemeMode(dark ? 'dark' : 'light');
createRoot(document.getElementById('root')!).render(<ApplicationTypography>
  <ConfigProvider theme={{ algorithm: dark ? [theme.darkAlgorithm, theme.compactAlgorithm] : theme.compactAlgorithm,
    token: { colorPrimary: '#30aaa5', fontFamily: '"DM Sans", "Microsoft YaHei UI", sans-serif' } }}>
    <Harness />
  </ConfigProvider>
</ApplicationTypography>);
