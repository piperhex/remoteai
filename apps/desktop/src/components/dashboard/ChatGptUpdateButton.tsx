import { useEffect, useState } from 'react';
import { Tooltip } from 'antd';
import { CircleArrowUp } from 'lucide-react';
import { isDesktopApp } from '../../../../../shared/platform/localBackend';
import { checkChatGptUpdate, type ChatGptUpdate } from '../../downloads/chatGptUpdate';
import type { Translate } from '../../i18n';

const CHECK_INTERVAL = 5 * 60_000;
const FOCUS_INTERVAL = 15_000;

export function ChatGptUpdateButton({ onSelect, t }: { onSelect: (update: ChatGptUpdate) => void; t: Translate }) {
  const [update, setUpdate] = useState<ChatGptUpdate | null>(null);
  useEffect(() => {
    if (!isDesktopApp) return;
    let lastCheck = 0;
    let flight: AbortController | undefined;
    const check = async () => {
      if (document.hidden || flight || Date.now() - lastCheck < FOCUS_INTERVAL) return;
      lastCheck = Date.now();
      const controller = new AbortController();
      flight = controller;
      const timeout = window.setTimeout(() => controller.abort(), FOCUS_INTERVAL);
      try {
        const value = await checkChatGptUpdate(controller.signal);
        if (flight) setUpdate(value);
      } catch {
        if (flight) setUpdate(null);
      } finally {
        clearTimeout(timeout);
        flight = undefined;
      }
    };
    void check();
    const timer = window.setInterval(check, CHECK_INTERVAL);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      flight?.abort();
      flight = undefined;
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  if (!update) return null;
  const label = t('chatGptUpdate.available');
  return <Tooltip title={label} styles={{ root: { maxWidth: 400 } }}>
    <button type="button" className="codex-connection-control is-connected" aria-label={label}
      onClick={() => onSelect(update)}><CircleArrowUp size={14} aria-hidden="true" /></button>
  </Tooltip>;
}
