import { useEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import { ChatQueue } from '../../../shared/remote-chat/views/ChatQueue';
import { getGuiController, retainGuiSession } from '../src/pages/codexGui/session';
import { QueuedMessages } from '../src/pages/codexGui/QueuedMessages';
import { Messages } from '../src/pages/codexGui/Messages';
import { RemoteQueue } from '../src/remoteChat/queue';
import 'antd/dist/reset.css';
import '../../../shared/remote-chat/views/chat.css';

const mode = new URLSearchParams(location.search).get('mode') ?? 'local';
const controller = getGuiController();
const remote = new RemoteQueue(() => controller);
const threadId = 'a';

function Harness() {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const ready = state.connection === 'ready' && Boolean(state.conversations[threadId])
    && Boolean(state.models.length) && !state.modelCatalogLoading && !state.modelSettingsLoading;
  useEffect(() => {
    const stop = retainGuiSession();
    void controller.connect().then(() => controller.select(threadId));
    return stop;
  }, []);
  return <ApplicationTypography><ConfigProvider theme={{
    algorithm: mode === 'web' ? theme.defaultAlgorithm : [theme.defaultAlgorithm, theme.compactAlgorithm],
    token: { colorPrimary: '#35ada7' },
  }}><main className="chat-page" style={{ maxWidth: 960, margin: '40px auto', padding: 24,
    display: 'flex', flexDirection: 'column', gap: 20, minHeight: 320 }}>
    <h1>待发送恢复验证 · {mode}</h1>
    <p role="status">{ready ? '已连接' : '连接中'}</p>
    {state.error && <p role="alert">{state.error}</p>}
    <Messages selected={threadId} value={state.conversations[threadId]} />
    {mode === 'local' ? <QueuedMessages threadId={threadId} messages={state.queued[threadId] ?? []}
      running={false} connected={ready} queue={controller.queue}
      editDisabled onEdit={() => {}} /> : <ChatQueue messages={remote.read().threads[threadId] ?? []}
      running={false} disabled={!ready} editDisabled edit={async () => {}}
      take={async () => undefined} act={async (operation, id) => {
        await remote.request({ operation, threadId, id });
      }} />}
  </main></ConfigProvider></ApplicationTypography>;
}

createRoot(document.getElementById('root')!).render(<Harness />);
