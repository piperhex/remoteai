import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { guiFontStyle, useGuiFontSize } from '../../../shared/appearance/fontSize';
import { applyThemeMode } from '../src/utils/themeMode';
import { TurnRetryProvider } from '../../../shared/chat/TurnRetryContext';
import { retryableTurnTarget, type TurnRetryTarget } from '../../../shared/chat/turnRetry';
import { CONTINUE_MESSAGE } from '../../../shared/remote-chat/composerAction';
import { Messages } from '../src/pages/codexGui/Messages';
import { conversation } from '../../../shared/conversation/events';
import type { Thread } from '../../../shared/conversation/types';
import { ChatMessages } from '../../../shared/remote-chat/views/ChatMessages';
import { MODEL_CAPACITY_MESSAGE } from '../../../shared/conversation/requestError';
import styles from '../../../shared/conversation/styles.module.less';
import '../../../shared/remote-chat/views/chat.css';
import '../src/pages/codexGui/remote/remoteGui.less';

const query = new URLSearchParams(location.search);
const capacity = query.has('capacity');
const remote = query.has('remote');
const desktop = query.has('desktop');
const stream = query.has('stream');
const interrupted = query.has('interrupted');
const dark = query.has('dark');
const panelWidth = Number(query.get('panelWidth')) || undefined;
await (interrupted ? import('../src/styles.css') : import('../../web/src/styles.css'));
if (interrupted) applyThemeMode(dark ? 'dark' : 'light');

const initial: Thread = { id: 'retry-thread', cwd: '', preview: '', updatedAt: 1, turns: [{
  id: 'failed', status: 'failed', error: capacity ? { message: MODEL_CAPACITY_MESSAGE }
    : { message: 'HTTP 502 Bad Gateway', additionalDetails: 'upstream timed out' },
  items: [{ id: 'question', type: 'userMessage', text: '请继续检查项目。' },
    { id: 'progress', type: 'agentMessage', text: '正在检查连接。', phase: 'commentary' }],
}] };
if (interrupted) {
  initial.turns![0].error = {
    eventId: 'interruption',
    occurredAtMs: new Date(2026, 11, 26, 23, 2, 41).getTime(),
    message: JSON.stringify({ type: 'error', status: 400, error: {
      message: 'client.proxyWebSocket.interrupted', code: 'upstream_disconnected',
      proxy_reason: query.has('legacy') ? undefined : 'service_restart',
    } }),
  };
  if (query.has('automatic')) initial.turns![0].connectionRetry = {
    errorId: 'interruption', attempt: 5, retryAtMs: Date.now() + 10_000,
  };
  if (query.has('continued')) initial.turns!.push({ id: 'continued', status: 'inProgress', items: [
    { id: 'continue', type: 'userMessage', content: [{ type: 'text', text: CONTINUE_MESSAGE }] },
    { id: 'reply', type: 'agentMessage', text: '已继续检查项目。', phase: 'commentary' },
  ] });
}
if (stream) {
  const turn = initial.turns![0];
  turn.status = 'inProgress';
  turn.error = null;
  turn.retryError = { message: 'Reconnecting... 1/5', codexErrorInfo: 'serverOverloaded',
    additionalDetails: MODEL_CAPACITY_MESSAGE, retryAtMs: Date.now() + 180_000 };
}
if (query.has('group')) {
  const turn = initial.turns![0];
  turn.requestErrors = [0, 1, 2].map(index => ({
    id: `error-${index}`, afterItemId: 'progress', itemCount: 2, willRetry: index < 2 || stream,
    error: { ...(index === 2 ? turn.error ?? turn.retryError : { message: 'HTTP 503' }),
      message: index === 2 ? (turn.error ?? turn.retryError)!.message : `HTTP 503 attempt ${index + 1}`,
      occurredAtMs: new Date(2026, 10, 1, 22, 28 + index, 16).getTime() },
  }));
}
const ACK_DELAY_MS = 400;

function Harness() {
  const font = useGuiFontSize();
  const [thread, setThread] = useState(initial);
  const [attempts, setAttempts] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const retry = async (target: TurnRetryTarget, cancel?: boolean) => {
    if (target.threadId !== thread.id || target.turnId !== thread.turns?.at(-1)?.id) return false;
    if (cancel) {
      setThread({ ...thread, turns: thread.turns.map(turn => ({ ...turn, connectionRetry: undefined })) });
      return true;
    }
    setAttempts(value => value + 1);
    await new Promise(resolve => setTimeout(resolve, ACK_DELAY_MS));
    if (attempts === 0 && !stream && !target.errorId) return false;
    const previous = thread.turns!.map(turn => stream ? { ...turn, status: 'interrupted' }
      : { ...turn, connectionRetry: undefined });
    setThread({ ...thread, turns: [...previous, { id: 'continued', status: 'inProgress', items: [
      { id: 'continue', type: 'userMessage', content: [{ type: 'text', text: CONTINUE_MESSAGE }] },
      { id: 'reply', type: 'agentMessage', text: '已继续检查项目。' },
    ] }] });
    return true;
  };
  return <TurnRetryProvider target={retryableTurnTarget(thread.id, thread.turns)} disabled={unavailable} onRetry={retry}>
    <main className={interrupted ? 'sessions-main' : undefined}
      style={{ height: '100vh', display: 'flex', flexDirection: 'column',
        ...(interrupted && { ...guiFontStyle(font), maxWidth: panelWidth, marginInline: 'auto' }) }}>
      <nav hidden={interrupted}><label><input type="checkbox" checked={unavailable}
        onChange={event => setUnavailable(event.target.checked)} />暂不可用</label>
        <output aria-label="发送次数">{attempts}</output></nav>
      {remote ? <div className={`chat-page ${desktop ? `${styles.page} gui-remote-workspace` : ''}`}
        style={{ flex: 1, minHeight: 0 }}><div className="chat-conversation">
        <ChatMessages thread={thread} />
      </div></div> : <div className={`${styles.page} ${styles.collapsed}`} style={{ flex: 1, minHeight: 0 }}>
        <div className={styles.workspace}><Messages selected={thread.id} value={conversation(thread)} /></div>
      </div>}
      <footer style={{ padding: 16 }}><input aria-label="消息草稿" /></footer>
    </main>
  </TurnRetryProvider>;
}

const algorithm = dark ? theme.darkAlgorithm : theme.defaultAlgorithm;
createRoot(document.getElementById('root')!).render(interrupted
  ? <ConfigProvider theme={{ algorithm: [algorithm, theme.compactAlgorithm] }}>
      <ApplicationTypography><Harness /></ApplicationTypography>
    </ConfigProvider> : <Harness />);
