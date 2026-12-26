import { useEffect, useRef, useState } from 'react';
import { uiText } from '../../../../../shared/localization/uiText';
import type { RequestSpeed } from '../../../../../shared/remote-chat/composer';
import { guiRequestSpeed } from './requestSpeedBridge';

export function useGuiRequestSpeed(active: boolean, threadId?: string | null) {
  const [speed, setSpeed] = useState<RequestSpeed>();
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changing = useRef(false);
  useEffect(() => {
    if (!active || threadId === undefined) return;
    let listening = true;
    const stop = guiRequestSpeed.subscribe((value, _, supported) => {
      setSpeed(value); setAvailable(supported); setError('');
    }, threadId);
    void guiRequestSpeed.read(threadId).catch(() => {
      if (listening) setError(uiText('client.workspaceSettings.couldNotLoadTheSpeedSettingPleaseTryAgainShortly'));
    });
    return () => { listening = false; stop(); };
  }, [active, threadId]);
  const onChange = async (next: RequestSpeed) => {
    if (changing.current || !active || threadId === undefined) return;
    changing.current = true; setBusy(true);
    try { await guiRequestSpeed.set(next, threadId); }
    catch { setError(uiText('client.workspaceSettings.couldNotChangeTheSpeedModePleaseTryAgainShortly')); }
    finally { changing.current = false; setBusy(false); }
  };
  return { speed, available, busy, error, onChange };
}
