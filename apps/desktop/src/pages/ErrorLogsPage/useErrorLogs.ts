import { useCallback, useEffect, useRef, useState } from "react";
import { useViewActive } from "../../../../../shared/RetainedView";
import { clearErrorLogs, listErrorLogs, type ErrorLogPage, type ErrorLogSource } from "../../api/errorLogs";
import { EMPTY_LOG_PAGE, LOG_DEFAULT_PAGE_SIZE } from "./pagination";
import { watchLocalGuiTool } from "../../api/guiToolUpdates";

export type ErrorLogFilter = "all" | ErrorLogSource;
type LogLoad = "refresh" | "poll";
type LogOperation = LogLoad | "clear";
interface LogView { filter: ErrorLogFilter; page: number; pageSize: number }
const INITIAL_VIEW: LogView = { filter: "all", page: 1, pageSize: LOG_DEFAULT_PAGE_SIZE };

export function useErrorLogs() {
  const visible = useViewActive();
  const [view, setView] = useState(INITIAL_VIEW);
  const [data, setData] = useState(EMPTY_LOG_PAGE);
  const [operation, setOperation] = useState<LogOperation | null>(null);
  const [error, setError] = useState<"load" | "clear" | null>(null);
  const currentView = useRef(INITIAL_VIEW);
  const snapshotId = useRef<number | null>(null);
  const generation = useRef(0);
  const active = useRef(false);
  const pushed = useRef(0);
  const inFlight = useRef(false);
  const pending = useRef<LogLoad | null>(null);
  const [paused, setPollingPaused] = useState(false);

  const load = useCallback(async (mode: LogLoad = "refresh"): Promise<void> => {
    if (!active.current) return;
    if (inFlight.current) { pending.current = mode; return; }
    inFlight.current = true;
    const requestGeneration = generation.current;
    const version = pushed.current;
    const requested = currentView.current;
    setOperation(mode);
    try {
      const result = await listErrorLogs({
        limit: requested.pageSize, source: requested.filter === "all" ? undefined : requested.filter,
        pagination: { page: requested.page, snapshotId: requested.page === 1 ? null : snapshotId.current },
      });
      if (!active.current || generation.current !== requestGeneration || version !== pushed.current) return;
      snapshotId.current = result.snapshotId;
      if (result.page !== requested.page) {
        currentView.current = { ...requested, page: result.page };
        setView(currentView.current);
      }
      setData(result);
      setError(null);
    } catch {
      if (active.current && generation.current === requestGeneration && version === pushed.current) setError("load");
    } finally {
      inFlight.current = false;
      if (active.current) setOperation(null);
      const next = pending.current;
      pending.current = null;
      if (next && active.current) void load(next);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    active.current = true;
    // Resume the same snapshot without covering the retained rows with a loading mask.
    if (currentView.current.page !== 1) void load("poll");
    return () => {
      active.current = false;
      pending.current = null;
      generation.current += 1;
    };
  }, [load, visible]);

  useEffect(() => {
    if (!visible || paused || view.page !== 1) return;
    let disposed = false;
    const mode = snapshotId.current == null ? "refresh" : "poll";
    if (mode === "refresh") setOperation(mode);
    const current = () => !disposed && active.current && currentView.current === view;
    const stop = watchLocalGuiTool<ErrorLogPage>({ operation: "errorLogs", limit: view.pageSize,
      source: view.filter === "all" ? undefined : view.filter }, result => {
      if (!current()) return;
      pushed.current++;
      pending.current = null;
      snapshotId.current = result.snapshotId;
      setData(result); setError(null);
      setOperation(previous => previous === "clear" ? previous : null);
    }, () => { if (current()) void load(mode); });
    return () => { disposed = true; stop(); };
  }, [visible, paused, view, load]);

  const navigate = useCallback((next: LogView) => {
    generation.current += 1;
    currentView.current = next;
    if (next.page === 1) snapshotId.current = null;
    setView(next);
    setData((previous) => ({ ...previous, entries: [] }));
    setError(null);
    setOperation("refresh");
    if (next.page !== 1 || paused) void load();
  }, [load, paused]);

  const clear = useCallback(async () => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setOperation("clear");
    try {
      await clearErrorLogs();
      // A confirmed clear still invalidates the retained page if the user navigated away.
      snapshotId.current = null;
      currentView.current = { ...currentView.current, page: 1 };
      setView(currentView.current);
      setData(EMPTY_LOG_PAGE);
      setError(null);
      return true;
    } catch {
      if (active.current) setError("clear");
      return false;
    } finally {
      inFlight.current = false;
      pending.current = null;
      if (active.current) setOperation(null);
    }
  }, []);

  const changePage = (page: number, pageSize: number) => navigate({
    ...currentView.current, page: pageSize === currentView.current.pageSize ? page : 1, pageSize,
  });
  const setFilter = (filter: ErrorLogFilter) => navigate({ ...currentView.current, filter, page: 1 });
  const refresh = () => navigate({ ...currentView.current, page: 1 });
  return { ...data, ...view, operation, error, refresh, clear, changePage, setFilter, setPollingPaused };
}
