import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { ProxySessionRequest } from "../../types";

const OVERSCAN = 6;
type RowPosition = number | "bottom";

// The sticky heading and the single-line rows share --row-height. Keep its
// fractional pixels: rounding each row would put the last request off screen.
function useRowSize(viewport: RefObject<HTMLDivElement>) {
  const [size, setSize] = useState({ rowHeight: 0, available: 0 });
  useLayoutEffect(() => {
    const node = viewport.current;
    const head = node?.querySelector("thead");
    if (!node || !head) return;
    const measure = () => {
      const rowHeight = head.getBoundingClientRect().height;
      if (!rowHeight || !node.clientHeight) return;
      const available = Math.max(0, node.clientHeight - rowHeight);
      setSize(old => old.rowHeight === rowHeight && old.available === available ? old : { rowHeight, available });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(head);
    return () => observer.disconnect();
  }, [viewport]);
  return size;
}

// Newest requests arrive at the top. Follow them there, but keep the same
// request and fractional offset under the sticky heading when reading history.
function anchoredRow(previous: ProxySessionRequest[], requests: ProxySessionRequest[], row: number) {
  if (row <= 0 || previous === requests) return row;
  const index = Math.floor(row);
  const id = previous[index]?.id;
  if (requests[index]?.id === id) return row;
  const next = requests.findIndex(request => request.id === id);
  return next < 0 ? row : row + next - index;
}

export function useRequestWindow(requests: ProxySessionRequest[], selectedId?: number) {
  const viewport = useRef<HTMLDivElement>(null);
  const { rowHeight, available } = useRowSize(viewport);
  const [first, setFirst] = useState<RowPosition>(0);
  const previous = useRef({ requests, selectedId, rowHeight, available });
  const position = useRef<RowPosition>(0);
  const focus = useRef<number>();
  const pageSize = rowHeight ? Math.ceil(available / rowHeight) : 0;
  const lastPage = Math.max(0, requests.length - pageSize);
  const offset = first === "bottom" ? lastPage : Math.min(first, lastPage);
  const start = Math.max(0, offset - OVERSCAN);
  const end = Math.min(requests.length, offset + pageSize + 1 + OVERSCAN);

  const onScroll = useCallback(() => {
    if (!viewport.current || !rowHeight) return;
    const { scrollTop, clientHeight, scrollHeight } = viewport.current;
    const atBottom = scrollTop > 0 && scrollHeight - scrollTop - clientHeight <= 1;
    const row = Math.max(0, scrollTop / rowHeight);
    position.current = atBottom ? "bottom" : row;
    setFirst(atBottom ? "bottom" : Math.floor(row));
  }, [rowHeight]);

  useLayoutEffect(() => {
    const node = viewport.current;
    const last = previous.current;
    previous.current = { requests, selectedId, rowHeight, available };
    if (!node) return;
    if (last.selectedId !== selectedId) focus.current = selectedId ?? last.selectedId;
    const target = focus.current == null ? -1 : requests.findIndex(item => item.id === focus.current);
    if (target < 0) focus.current = undefined;
    if (!rowHeight) return;
    // The browser may already have clamped scrollTop to the new, shorter height.
    const resized = rowHeight !== last.rowHeight || available !== last.available;
    const row = resized ? position.current : node.scrollTop / rowHeight;
    let top = row === "bottom" ? requests.length * rowHeight - available
      : anchoredRow(last.requests, requests, row) * rowHeight;
    if (target >= 0) {
      top = Math.min(target * rowHeight, Math.max(top, (target + 1) * rowHeight - available));
    }
    if (Math.abs(node.scrollTop - top) > 0.5) node.scrollTop = top;
    onScroll();
  }, [requests, selectedId, rowHeight, available, onScroll]);

  // On returning from the inspector the selected button may need to be remounted first.
  useLayoutEffect(() => {
    if (focus.current == null) return;
    const button = viewport.current?.querySelector<HTMLButtonElement>(`button[data-request-id="${focus.current}"]`);
    if (!button) return;
    button.focus({ preventScroll: true });
    focus.current = undefined;
  }, [start, end, selectedId]);

  // Keep the full height even between removal of the old rows and insertion
  // of the next ones. Otherwise WebKit can clamp the scroll offset mid-commit.
  const bodyStyle = {
    height: requests.length * rowHeight,
    "--before": `${start * rowHeight}px`,
    "--after": `${(requests.length - end) * rowHeight}px`,
  } as CSSProperties;
  return { viewport, onScroll, start, end, bodyStyle };
}
