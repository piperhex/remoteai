import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { phoneThreads } from '../../../../../shared/conversation/phoneThreads';
import type { GuiController } from './controller';

const subscribeVisibility = (listener: () => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};
const isVisible = () => document.visibilityState !== 'hidden';

/** Suspend presentation only; the shared controller, queue and remote host continue receiving events. */
export function useVisibleGuiState(controller: GuiController, active: boolean, observeDraft = false) {
  const visible = useSyncExternalStore(subscribeVisibility, isVisible);
  const enabled = (active || observeDraft) && visible;
  const last = useRef(controller.getSnapshot());
  const subscribe = useCallback((listener: () => void) =>
    enabled ? controller.subscribe(listener) : () => {}, [controller, enabled]);
  const snapshot = useCallback(() => {
    if (enabled) last.current = controller.getSnapshot();
    else if (Object.keys(last.current.conversations).some(id => id !== last.current.selected)
      || Object.keys(last.current.queued).length
      || last.current.approvals.length) {
      // Retain only the displayed conversation so navigation preserves its bounded message window.
      // Other histories and queued attachments must remain eligible for controller eviction.
      const { selected, conversations } = last.current;
      const current = selected ? conversations[selected] : undefined;
      last.current = { ...last.current, conversations: selected && current ? { [selected]: current } : {},
        queued: {}, approvals: [] };
    }
    return last.current;
  }, [controller, enabled]);
  const state = useSyncExternalStore(subscribe, snapshot);
  // The controller also serves remote peers. Its underlying catalog must keep every phone and PC thread.
  const phoneId = state.phone?.deviceId;
  const threads = useMemo(() => state.threads.filter(thread => phoneThreads.matches(thread.id, phoneId)),
    [state.threads, phoneId]);
  const conversations = useMemo(() => phoneId || phoneThreads.size
    ? Object.fromEntries(Object.entries(state.conversations).filter(([id]) => phoneThreads.matches(id, phoneId)))
    : state.conversations, [state.conversations, phoneId]);
  return { state: { ...state, threads, conversations }, visible: active && visible };
}
