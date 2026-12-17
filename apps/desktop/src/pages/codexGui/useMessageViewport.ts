import { useLayoutEffect } from 'react';
import { useCommittedCallback } from '../../../../../shared/chat/useCommittedCallback';
import { useShortHistoryFollow } from '../../../../../shared/chat/useHistoryGestures';
import type { ThreadScrollPositions } from '../../../../../shared/chat/threadScrollPosition';
import type { Conversation, Turn } from '../../../../../shared/conversation/types';
import { useFollowScroll } from './useFollowScroll';
import type { GuiReadingPosition } from './guiReadingPosition';
import { useMessageWindow } from './useMessageWindow';

export function useMessageViewport({ selected, active, value, positions, loadEarlier, loadLater, onShowLatest }: {
  selected: string | null; active: boolean; value?: Conversation; positions?: ThreadScrollPositions<GuiReadingPosition>;
  loadEarlier?: () => Promise<Turn[] | undefined>;
  loadLater?: () => Promise<void>;
  onShowLatest?: () => void;
}) {
  const scroll = useFollowScroll(selected, active, positions);
  const history = useMessageWindow({ selected, active, turns: value?.turns, viewport: scroll.viewport,
    movement: scroll.movement, away: scroll.away, savedStart: scroll.savedStart, pauseFollowing: scroll.pauseFollowing,
    hasEarlier: value?.historyPage?.hasMore, loadEarlier, loadLater });
  useShortHistoryFollow(scroll.viewport, selected, history.hasNewer, () => {
    if (scroll.follow.current || !active) return;
    scroll.jumpToLatest();
    onShowLatest?.();
  });
  const onScroll = useCommittedCallback(() => {
    const paused = !scroll.follow.current;
    scroll.onScroll(history.onScroll(), history.start, history.hasNewer);
    if (paused && scroll.follow.current) onShowLatest?.();
  });
  const onResize = useCommittedCallback(() => {
    const node = scroll.viewport.current;
    if (!active || !node?.clientHeight) return;
    // A reader scroll can be pending when browser layout notifications arrive.
    onScroll();
    if (scroll.follow.current) node.scrollTop = node.scrollHeight;
    else scroll.restoreReading(history.start);
    scroll.movement.remember(node);
    scroll.updateScrollButton();
  });
  useLayoutEffect(() => {
    if (active && scroll.away) scroll.restoreReading(history.start);
  }, [active, selected, scroll.away, scroll.restoreReading, history.entries, history.start]);
  useLayoutEffect(() => {
    const node = scroll.viewport.current;
    const body = scroll.content.current;
    if (!active || !body || !node) return;
    const observer = new ResizeObserver(onResize);
    observer.observe(body, { box: 'border-box' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, scroll.viewport, scroll.content, onResize]);
  return { history, onScroll, viewport: scroll.viewport, content: scroll.content,
    jumpToLatest: scroll.jumpToLatest, showJumpToLatest: scroll.showJumpToLatest };
}
