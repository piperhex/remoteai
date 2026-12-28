import type { PaseoAgentHandle } from '@getpaseo/client';
import type { CliEntry } from '../../../shared/cli-gui/types';
import type { CliImages } from './images';
import { timelineEntry } from './mapping';
import type { GeminiProject } from './geminiProject';

type TimelinePage = Awaited<ReturnType<PaseoAgentHandle['timeline']['refetch']>>;
export const HISTORY_PAGE_SIZE = 100;
const MAX_CACHED_BOUNDARIES = 500;
const userCount = (page: TimelinePage) => page.entries.filter(entry => entry.item.type === 'user_message').length;

export async function olderTimelinePage(agent: PaseoAgentHandle, page: TimelinePage) {
  const cursor = page.startCursor;
  if (!cursor) throw new Error('client.cliGui.historyFailed');
  const older = await agent.timeline.refetch({
    direction: 'before', cursor, limit: HISTORY_PAGE_SIZE, projection: 'projected',
  });
  if (older.error || !older.agent || older.startCursor?.epoch !== cursor.epoch
    || !older.entries.length || older.startCursor.seq >= cursor.seq) throw new Error('client.cliGui.historyFailed');
  return older;
}

/** Native replay drops client IDs (and Gemini has no user message IDs at all).
 * Persist the user-turn ordinal before sending, then resolve it within each replay epoch.
 * Cache older-page counts so normal live refreshes never rescan the whole conversation.
 */
export class CliImageHistory {
  private offsets = new Map<string, number>();
  constructor(private readonly images: CliImages) {}

  private async offset(agent: PaseoAgentHandle, initial: TimelinePage): Promise<number> {
    const pending: { key: string; count: number }[] = [];
    let page = initial;
    let offset = 0;
    while (page.hasOlder) {
      const cursor = page.startCursor;
      if (!cursor) throw new Error('client.cliGui.historyFailed');
      const key = JSON.stringify([agent.id, cursor.epoch, cursor.seq]);
      const cached = this.offsets.get(key);
      if (cached !== undefined) { offset = cached; break; }
      pending.push({ key, count: userCount(page) });
      page = await olderTimelinePage(agent, page);
    }
    let count = offset + userCount(page);
    for (const boundary of pending.reverse()) {
      this.offsets.set(boundary.key, count); count += boundary.count;
    }
    if (this.offsets.size > MAX_CACHED_BOUNDARIES) this.offsets.clear();
    return count - userCount(initial);
  }

  async nextOrdinal(agent: PaseoAgentHandle) {
    const page = await agent.timeline.refetch({ limit: HISTORY_PAGE_SIZE, projection: 'projected' });
    if (page.error || !page.agent) throw new Error('client.cliGui.historyFailed');
    return await this.offset(agent, page) + userCount(page) + 1;
  }

  async entries(agent: PaseoAgentHandle, page: TimelinePage, linked = false,
    project?: GeminiProject): Promise<CliEntry[]> {
    const items = project && await Promise.all(page.entries.map(entry => project.timeline(entry.item)));
    const saved = await this.images.has(agent.id);
    let ordinal = saved || linked ? await this.offset(agent, page) : 0;
    return Promise.all(page.entries.map(async (entry, index) => {
      const mapped = timelineEntry(items?.[index] ?? entry.item, entry.seqStart, entry.seqEnd);
      if (entry.item.type === 'user_message') ordinal++;
      if (linked) mapped.ordinal = ordinal;
      if (!saved || entry.item.type !== 'user_message') return mapped;
      const image = await this.images.message(agent.id, ordinal, entry.item.clientMessageId ?? entry.item.messageId);
      return image ? { ...mapped, ...image } : mapped;
    }));
  }
}
