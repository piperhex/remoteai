import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { shouldFollowScroll, shouldShowScrollToBottom } from "../../../../../shared/chat/scrollPosition";
import { useScrollMovement } from "../../../../../shared/chat/useScrollMovement";
import { useVirtualScroll } from '../../../../../shared/chat/virtualScroll';
import { captureThreadPosition, restoreThreadPosition, ThreadScrollPositions }
  from '../../../../../shared/chat/threadScrollPosition';
import type { MessageCursor } from './messageWindow';
import type { GuiReadingPosition } from './guiReadingPosition';

export function useFollowScroll(selected: string | null, active = true,
  store?: ThreadScrollPositions<GuiReadingPosition>) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const movement = useScrollMovement(viewport, follow);
  const [ownPositions] = useState(() => new ThreadScrollPositions<GuiReadingPosition>());
  const positions = store ?? ownPositions;
  const saved = positions.get(selected);
  const away = Boolean(saved);
  const [, setAway] = useState(false);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  useVirtualScroll({ viewport, following: follow, movement, scope: selected });
  const updateScrollButton = useCallback(() => {
    const node = viewport.current;
    if (node) setShowJumpToLatest(shouldShowScrollToBottom({
      contentHeight: node.scrollHeight, viewportHeight: node.clientHeight, offset: node.scrollTop,
    }));
  }, []);
  const jumpToLatest = useCallback(() => {
    positions.forget(selected);
    follow.current = true;
    setAway(false);
    setShowJumpToLatest(false);
    if (viewport.current) {
      viewport.current.scrollTo({ top: viewport.current.scrollHeight });
      movement.remember(viewport.current);
    }
  }, [movement, positions, selected]);
  const pauseFollowing = useCallback((start?: MessageCursor) => {
    const node = viewport.current;
    if (!active || !node) return;
    positions.remember(selected, { ...captureThreadPosition(node), start });
    follow.current = false;
    setAway(true);
    updateScrollButton();
  }, [active, positions, selected, updateScrollButton]);
  const restoreReading = useCallback((start?: MessageCursor) => {
    const node = viewport.current;
    const reading = positions.get(selected);
    if (!active || !node || !reading || !restoreThreadPosition(node, reading)) return;
    if (start && (start.turnId !== reading.start?.turnId || start.itemId !== reading.start?.itemId)) {
      positions.remember(selected, { ...reading, start });
    }
    movement.remember(node);
    updateScrollButton();
  }, [active, movement, positions, selected, updateScrollButton]);
  useLayoutEffect(() => {
    if (!active) return;
    follow.current = !away;
    setAway(away);
    if (away) restoreReading();
    else jumpToLatest();
  }, [selected, active, away, jumpToLatest, restoreReading]);
  const onScroll = (offsetChange: number, start?: MessageCursor, hasNewer = false) => {
    updateScrollButton();
    const node = viewport.current;
    if (!node || !active || offsetChange === 0) return;
    if (!hasNewer && shouldFollowScroll({ contentHeight: node.scrollHeight, viewportHeight: node.clientHeight,
      offset: node.scrollTop, movement: offsetChange })) {
      follow.current = true;
      positions.forget(selected);
      setAway(false);
    } else pauseFollowing(start);
  };
  return { viewport, content, movement, follow, away, savedStart: saved?.start,
    showJumpToLatest, onScroll, jumpToLatest, pauseFollowing, restoreReading, updateScrollButton };
}
