import { useEffect, useState } from 'react';
import { Tooltip } from 'antd';
import { CircleArrowUp } from 'lucide-react';
import { subscribeClientUpdate } from '../../../../../shared/realtime/topicStore';
import { isDesktopApp } from '../../../../../shared/platform/localBackend';
import { checkChatGptUpdate, type ChatGptUpdate } from '../../downloads/chatGptUpdate';
import type { Translate } from '../../i18n';

const CHECK_TIMEOUT = 15_000;

export function ChatGptUpdateButton({ onSelect, t }: { onSelect: (update: ChatGptUpdate) => void; t: Translate }) {
  const [update, setUpdate] = useState<ChatGptUpdate | null>(null);
  useEffect(() => {
    if (!isDesktopApp) return;
    let flight: AbortController | undefined;
    let fallback = false;
    let manifest: unknown;
    const check = async (release?: unknown) => {
      flight?.abort();
      const controller = new AbortController();
      flight = controller;
      const timeout = window.setTimeout(() => controller.abort(), CHECK_TIMEOUT);
      try {
        const value = await checkChatGptUpdate(controller.signal, release);
        if (!controller.signal.aborted) setUpdate(value);
      } catch {
        if (!controller.signal.aborted) setUpdate(null);
      } finally {
        clearTimeout(timeout);
        if (flight === controller) flight = undefined;
      }
    };
    const stop = subscribeClientUpdate('releases', data => {
      const release = (data as { chatGptWindows?: unknown } | null)?.chatGptWindows;
      if (!release || JSON.stringify(release) === JSON.stringify(manifest)) return;
      manifest = release;
      void check(release);
    });
    const legacy = subscribeClientUpdate('unavailable', () => {
      if (fallback || manifest) return;
      fallback = true;
      void check();
    });
    const focus = () => { if (manifest && !flight && !document.hidden) void check(manifest); };
    window.addEventListener('focus', focus);
    return () => {
      stop(); legacy(); flight?.abort();
      window.removeEventListener('focus', focus);
    };
  }, []);
  if (!update) return null;
  const label = t('chatGptUpdate.available');
  return <Tooltip title={label} styles={{ root: { maxWidth: 400 } }}>
    <button type="button" className="codex-connection-control is-connected" aria-label={label}
      onClick={() => onSelect(update)}><CircleArrowUp size={14} aria-hidden="true" /></button>
  </Tooltip>;
}
