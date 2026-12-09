import type { Page } from '@playwright/test';
import type { Thread, Turn } from '../../../shared/conversation/types';
import type { HistoryWindow } from '../../../shared/remote-chat/historyPage';
import { localBackend } from './cli-gui-support';

export type ScrollMode = 'local' | 'remote' | 'web';
const TITLE = '邮箱检查记录';
const SECOND_TITLE = '部署记录';
const LAST = 23;
const PAGE_SIZE = 10;

function messageTurn(index: number, paragraphs = 4): Turn {
  const message = Array.from({ length: paragraphs }, (_, i) =>
    `第 ${index} 项的第 ${i + 1} 条检查结果。已核对邮件列表、附件预览和回复界面。`).join('\n\n');
  return { id: `turn-${index}`, status: 'completed', items: [{
    id: `reply-${index}`, type: 'agentMessage', phase: 'final_answer', text: `### 邮箱检查 ${index}\n\n${message}`,
  }] };
}

interface Request { operation: string; threadId?: string; archived?: boolean; window?: HistoryWindow }

export async function threadScrollFixture(page: Page, mode: ScrollMode, fillCache = false) {
  let thread: Thread = { id: 'mail', name: TITLE, cwd: 'F:/projects/remoteai', preview: '', updatedAt: 10,
    turns: Array.from({ length: LAST + 1 }, (_, i) => messageTurn(i)) };
  const other = { ...thread, id: 'deploy', name: SECOND_TITLE, updatedAt: 9, turns: [messageTurn(100)] };
  const others = Array.from({ length: fillCache ? 8 : 0 }, (_, i) => ({
    ...other, id: `archive-${i}`, name: `归档检查 ${i}`, cwd: `F:/projects/check-${i}`, turns: [messageTurn(200 + i)],
  }));
  const summaries = [thread, other, ...others].map(({ turns: _turns, ...summary }) => summary);
  await localBackend(page, true, { threads: summaries });
  let pending: Promise<void> | undefined;
  let release = () => {};
  let holdOlderOnly = false;
  let finishedHeldReads = 0;
  const reads: HistoryWindow[] = [];
  async function response(body: Request) {
    if (body.operation === 'list') return { data: body.archived ? [] : summaries, nextCursor: null };
    const source = body.threadId === thread.id ? thread : others.find(entry => entry.id === body.threadId) ?? other;
    if (source === thread && (body.operation === 'read' || body.operation === 'syncHistory')) {
      reads.push(body.window ?? {});
      if (pending && (!holdOlderOnly || body.window?.older)) { await pending; finishedHeldReads++; }
    }
    // Each fixture turn contains exactly one message. The host returns ten at a time.
    const turns = source.turns!;
    const cursor = turns.findIndex(turn => turn.id === body.window?.start?.turnId);
    const start = cursor < 0 ? Math.max(0, turns.length - PAGE_SIZE)
      : Math.max(0, cursor - (body.window?.older ? PAGE_SIZE : 0));
    const first = turns[start];
    return { thread: { ...source, turns: turns.slice(start) },
      page: { hasMore: start > 0, start: { turnId: first.id, itemId: first.items[0].id } } };
  }
  if (mode === 'local') {
    await page.route('**/__codex_switch__/api/invoke', async route => {
      const { command, args } = route.request().postDataJSON();
      if (command !== 'codex_gui_request' || args.request.operation !== 'read') return route.fallback();
      return route.fulfill({ json: { ok: true, result: { data: await response(args.request) } } });
    });
  } else {
    await page.route('**/__thread_history__', async route =>
      route.fulfill({ json: await response(route.request().postDataJSON()) }));
  }
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&historyFixture`, { waitUntil: 'domcontentloaded' });
  return {
    viewport: page.getByLabel(mode === 'local' ? '对话消息' : '聊天记录', { exact: true }),
    jump: page.getByRole('button', { name: mode === 'local' ? '回到最新消息' : '回到底部', exact: true }),
    open: () => page.getByRole('button', { name: TITLE, exact: true }).first().click(),
    switchAway: () => page.getByRole('button', { name: SECOND_TITLE, exact: true }).first().click(),
    otherTitles: others.map(entry => entry.name),
    hold: (olderOnly = false) => {
      reads.length = 0;
      holdOlderOnly = olderOnly;
      finishedHeldReads = 0;
      pending = new Promise<void>(resolve => { release = resolve; });
    },
    release: () => { release(); pending = undefined; },
    reads: () => reads.length,
    windows: reads,
    finishedHeldReads: () => finishedHeldReads,
    grow: () => {
      thread = { ...thread, turns: [...thread.turns!.map(turn => turn.id === 'turn-22' ? messageTurn(22, 35) : turn),
        messageTurn(LAST + 1, 14)] };
    },
  };
}
