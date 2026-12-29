import { GIT_WORKFLOW } from '../../../../shared/remote-chat/gitExtras/protocol';
import type { TerminalRead } from '../../../../shared/terminal/types';
import { observeLatest } from './observeLatest';

type Body = Record<string, unknown>;
type Frame = { data: unknown } | { unavailable: true; legacy?: true };
export type ProjectToolObserver = (body: Body, receive: (data: unknown) => void,
  unavailable: (reason?: 'legacy') => void) => () => void;

const projectReads = new Set(['guiTerminalRead', 'guiTerminalList', 'guiGitChanges', 'guiGitHistory',
  'guiGitRepository', 'guiGitWorkspace', GIT_WORKFLOW, 'guiGitSettings', 'guiTaskReview']);
export const projectReadOperation = (operation: unknown) => typeof operation === 'string' && projectReads.has(operation);

const MAX_PENDING = 8;

/** A project relay never repeatedly requests state from the other PC. Snapshots can supersede
 * each other. Terminal chunks must be delivered in order, with a bounded backlog. */
export function observeProjectTool(body: Body, terminal: Body | undefined, watch: ProjectToolObserver | undefined,
  send: (params: Frame) => Promise<void>, stop: () => void) {
  if (!terminal) return observeLatest((receive, unavailable) => watch?.(body, receive, unavailable), send, stop);
  const input = terminal;
  const pending: Frame[] = [];
  let generation = 0;
  let close: (() => void) | undefined;
  let sending = false;
  let stopped = false;
  function suspend() {
    generation++;
    const detach = close;
    close = undefined;
    detach?.();
  }
  async function flush() {
    if (sending || stopped) return;
    sending = true;
    try {
      while (pending.length && !stopped) {
        const frame = pending.shift()!;
        await send(frame);
        if (stopped) return;
        if ('unavailable' in frame) { stop(); return; }
        const result = frame.data as TerminalRead;
        if (!result.found || result.events.some(event => event.type === 'exit')) { stop(); return; }
        input.cursor = result.cursor;
      }
    } catch { stop(); return; }
    finally { sending = false; }
    // A slow viewer pauses the upstream subscription. Resume from its last delivered cursor.
    if (!stopped && !close) subscribe();
  }
  function subscribe() {
    const current = ++generation;
    const enqueue = (frame: Frame) => {
      if (stopped || current !== generation) return;
      pending.push(frame);
      if (pending.length >= MAX_PENDING || 'unavailable' in frame) suspend();
      void flush();
    };
    const unavailable = (reason?: 'legacy') =>
      enqueue(reason === 'legacy' ? { unavailable: true, legacy: true } : { unavailable: true });
    try {
      if (!watch) { unavailable(); return; }
      const detach = watch(body, data => enqueue({ data }), unavailable);
      if (current !== generation || stopped) detach();
      else close = detach;
    } catch { unavailable(); }
  }
  subscribe();
  return () => { stopped = true; pending.length = 0; suspend(); };
}
