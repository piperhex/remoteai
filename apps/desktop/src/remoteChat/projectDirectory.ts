import { codexIndex, memberFor, readProjectIndex, readSummaries } from '../pages/codexGui/projectIndex';
import { getGuiController } from '../pages/codexGui/session';
import { guiSidebar, type CatalogChange } from '../pages/codexGui/sidebarBridge';
import type { Thread } from '../../../../shared/conversation/types';
import { phoneThreads } from '../../../../shared/conversation/phoneThreads';
import { sidebarEntries, sidebarThreadEntries, summaryEntry,
  type ChatDirectoryEntry } from '../../../../shared/chat/directory/documents';
import type { ProjectIndex } from '../../../../shared/chat/directory/projectIndex';
import { DirectoryBudget, initialPage, projectHeadings, ProjectPageHistory,
  type ProjectPage, type ProjectRow } from '../../../../shared/chat/directory/projects';
import type { DirectoryRemoval } from '../../../../shared/chat/directory/protocol';
import { getChatPolicy } from '../../../../shared/remote-chat/policy';

type CatalogRow = { thread: Thread; archived: boolean };
interface Options {
  phoneId?: string;
  archived: boolean;
  compact: boolean;
  entries: Map<string, ChatDirectoryEntry>;
  icon: (source: string) => string;
}

function presented(thread: Thread) {
  const row = guiSidebar.snapshot().threads[thread.id];
  return row ? { ...thread, cwd: row.cwd, name: row.title,
    status: { type: row.running ? 'active' : 'idle' } } : thread;
}

/** A single journal contains every expanded project, even when the client opens more than eight projects. */
export class HostProjectDirectory {
  readonly history = new ProjectPageHistory();
  private rows = new Map<string, ProjectRow>();
  private index?: ProjectIndex;
  private pendingChanges = new Map<string, CatalogRow | undefined>();
  constructor(private readonly options: Options) {}

  private build() {
    const { archived, entries } = this.options;
    const index = codexIndex(this.rows.values(), getGuiController().getSnapshot(), archived);
    for (const item of entries.values()) if (item.kind === 'thread') index.mark(item.value.id);
    return index;
  }

  async open() {
    const rows = await readProjectIndex(this.options.archived).catch(() => undefined);
    if (!rows) return;
    const include = (id: string) => !guiSidebar.isDeleted(id) && phoneThreads.matches(id, this.options.phoneId);
    this.rows = new Map(rows.filter(row => include(row.id)).map(row => [row.id, row]));
    const state = getGuiController().getSnapshot();
    if (this.options.archived === state.archived) {
      for (const { id, cwd, updatedAt } of state.threads) {
        if (!this.rows.has(id) && include(id)) this.rows.set(id, { id, cwd, updatedAt });
      }
    }
    this.index = this.build();
    for (const [id, row] of this.pendingChanges) this.change(id, row);
    this.pendingChanges.clear();
    const initial = await this.page(initialPage(this.index.headings(), this.options.compact), true);
    return initial.additions;
  }

  private async summaries(page: ProjectPage) {
    const index = this.index!;
    const ids = index.select(page, getChatPolicy().threadPageSize);
    const since = guiSidebar.version();
    const known = new Map<string, Thread>();
    for (const id of ids) {
      const row = guiSidebar.catalogRow(id);
      if (row && row.archived === this.options.archived && row.thread.updatedAt >= index.get(id)!.updatedAt) {
        known.set(id, row.thread);
      }
    }
    const results = await readSummaries(ids.filter(id => !known.has(id)), this.options.archived);
    if (results.length) guiSidebar.observe(results, since, this.options.archived);
    return ids;
  }

  async page(page?: ProjectPage, initial = false) {
    const { archived, entries, icon } = this.options;
    const ids = page ? await this.summaries(page) : [];
    const index = this.index!;
    const sidebar = guiSidebar.snapshot();
    const additions: ChatDirectoryEntry[] = [];
    const removals: DirectoryRemoval[] = [];
    const budget = new DirectoryBudget();
    const keys = budget.reserve(page?.keys ?? [], key => index.entry(key));
    for (const id of ids) {
      const member = index.get(id);
      if (!member || !keys.has(member.key) || entries.has('thread:' + id)) continue;
      const row = guiSidebar.catalogRow(id);
      if (!row || row.archived !== archived) {
        index.remove(id);
        this.rows.delete(id);
        continue;
      }
      const data = [summaryEntry(presented(row.thread)), ...sidebarThreadEntries(sidebar, id)];
      if (!budget.take(data)) break;
      index.mark(id);
      additions.push(...data);
    }
    for (const key of keys) {
      const entry = index.entry(key);
      if (entry) additions.push(entry);
      else if (entries.has(key)) removals.push({ key, reason: 'outOfScope' });
    }
    if (initial || !page) {
      const structure = [...sidebarEntries(sidebar, new Set(), icon), ...index.headings()];
      const { headings, marker } = projectHeadings(structure, key => keys.has(key) || entries.has(key), budget);
      additions.push(...headings, marker);
    }
    return { additions, removals };
  }

  private change(id: string, row: CatalogRow | undefined) {
    if (!this.index) { this.pendingChanges.set(id, row); return; }
    if (!row || row.archived !== this.options.archived || !phoneThreads.matches(id, this.options.phoneId)) {
      this.rows.delete(id);
      this.index.remove(id);
      return;
    }
    const thread = guiSidebar.catalogRow(id)?.thread ?? row.thread;
    this.rows.set(id, { id, cwd: thread.cwd, updatedAt: thread.updatedAt });
    const member = memberFor(getGuiController().getSnapshot(), false);
    this.index.upsert(member(thread, row.thread.status?.type === 'active'));
  }

  update(change: CatalogChange, updates: Map<string, CatalogRow | undefined>,
    output: { upserts: ChatDirectoryEntry[]; removals: DirectoryRemoval[] }) {
    const keys = new Set<string>();
    const { entries } = this.options;
    const visible = new Set(output.upserts.map(item => item.key));
    for (const id of change.ids) {
      const before = this.index?.get(id);
      if (before && entries.has(before.key)) keys.add(before.key);
      if (updates.has(id) || change.deleted === id) this.change(id, updates.get(id));
      else if (before) this.index!.upsert({ ...before, unread: guiSidebar.snapshot().readState[id]?.unread });
      const after = this.index?.get(id);
      if (!after) continue;
      if (visible.has('thread:' + id) || entries.has('thread:' + id)) this.index!.mark(id);
      if (change.live || entries.has(after.key)) keys.add(after.key);
    }
    if (!this.index) return;
    if (change.global) {
      this.index = this.build();
      for (const item of entries.values()) if (item.kind === 'project') keys.add(item.key);
      const cursor = entries.get('@page');
      if (cursor?.kind === 'page' && cursor.complete) {
        for (const item of this.index.headings()) if (!entries.has(item.key)) keys.add(item.key);
      }
    }
    for (const key of keys) {
      const entry = this.index.entry(key);
      if (entry) output.upserts.push(entry);
      else if (entries.has(key)) output.removals.push({ key, reason: 'outOfScope' });
    }
  }
}
