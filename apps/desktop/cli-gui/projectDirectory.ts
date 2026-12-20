import type { PaseoAgent, PaseoClient } from '@getpaseo/client';
import { ProjectIndex } from '../../../shared/chat/directory/projectIndex';
import { DirectoryBudget, initialPage, projectHeadings, projectKey, PROJECT_DESKTOP, ProjectPageHistory,
  type ProjectPage } from '../../../shared/chat/directory/projects';
import type { DirectoryJournal } from '../../../shared/chat/directory/journal';
import type { DirectoryRemoval } from '../../../shared/chat/directory/protocol';
import { cliKey, cliSummary } from '../../../shared/cli-gui/summary';
import type { CliSession, CliDirectoryEntry, ExternalEngine } from '../../../shared/cli-gui/types';

const SDK_INDEX_PAGE = 100;
type Summary = (agent: PaseoAgent, engine: ExternalEngine) => Promise<CliSession>;

/** The SDK has a flat owned-agent index. Share its scan across providers and remote clients. */
export class CliProjectCatalog {
  readonly sessions = new Map<string, CliSession>();
  private changes = new Set<string>();
  private cleanup = new Set<() => void>();
  private pending?: Promise<void>;
  private ready = false;
  private closed = false;
  constructor(private readonly client: PaseoClient, private readonly summary: Summary,
    private readonly invalidate: () => void) {}

  load() { return this.pending ??= this.scan(); }

  observe(key: string, session?: CliSession) {
    if (!this.ready) this.changes.add(key);
    const previous = this.sessions.get(key);
    if (this.ready && JSON.stringify(previous) === JSON.stringify(session)) return false;
    if (!session || session.backing) this.sessions.delete(key);
    else this.sessions.set(key, session);
    return true;
  }

  private async scan() {
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.client.agents.list({
        filter: { labels: { remoteai: 'cli-gui' }, includeArchived: true },
        page: { limit: SDK_INDEX_PAGE, cursor }, sort: [{ key: 'updated_at', direction: 'desc' }], subscribe: {},
      });
      const subscription = page.subscription;
      if (this.closed) {
        await subscription?.release().catch(() => {});
        throw new Error('client.cliGui.requestFailed');
      }
      if (subscription) {
        let first = true;
        const unsubscribe = subscription.subscribe({
          snapshot: () => { if (first) first = false; else this.invalidate(); },
          update: () => {}, error: this.invalidate,
        });
        this.cleanup.add(() => { unsubscribe(); void subscription.release().catch(() => {}); });
      }
      await Promise.all(page.entries.map(async ({ agent }) => {
        if (agent.labels.remoteai !== 'cli-gui' || agent.labels.remoteaiBacking === '1'
          || (agent.provider !== 'claude' && agent.provider !== 'gemini')) return;
        const session = cliSummary(await this.summary(agent, agent.provider));
        const key = cliKey(session);
        if (!session.backing && !this.changes.has(key)) this.sessions.set(key, session);
      }));
      cursor = page.pageInfo.nextCursor ?? undefined;
      if (cursor && seen.has(cursor)) throw new Error('client.cliGui.requestFailed');
      if (cursor) seen.add(cursor);
    } while (cursor && !this.closed);
    if (this.closed) throw new Error('client.cliGui.requestFailed');
    this.ready = true;
    this.changes.clear();
  }

  close() {
    this.closed = true;
    for (const cleanup of this.cleanup) cleanup();
    this.cleanup.clear();
    this.sessions.clear();
  }
}

export class CliProjectView {
  readonly history = new ProjectPageHistory();
  private index = new ProjectIndex(new Map());
  constructor(private readonly catalog: CliProjectCatalog, private readonly options: {
    phoneId?: string;
    engine: ExternalEngine; archived: boolean; compact?: boolean; journal: DirectoryJournal<CliDirectoryEntry>;
  }) {
    for (const session of catalog.sessions.values()) {
      if (session.engine === options.engine && session.archived === options.archived
        && session.phoneId === options.phoneId) this.upsert(session);
    }
  }

  private upsert(session: CliSession) {
    const { cwd, status, permissionCount } = session;
    this.index.upsert({ id: cliKey(session), cwd, key: projectKey(cwd),
      updatedAt: Date.parse(session.updatedAt) / 1000 || 0, running: status === 'running' || !!permissionCount });
  }

  page(page?: ProjectPage) {
    const { journal, compact } = this.options;
    const first = !journal.entries.has('@page');
    const selected = first ? initialPage(this.index.headings(), compact) : page;
    const entries: CliDirectoryEntry[] = [];
    const budget = new DirectoryBudget();
    const keys = budget.reserve(selected?.keys ?? [], key => this.index.entry(key));
    if (selected) {
      for (const id of this.index.select({ ...selected, keys: [...keys] }, PROJECT_DESKTOP.page)) {
        const session = this.catalog.sessions.get(id);
        if (!session) continue;
        const entry = { key: id, kind: 'session' as const, value: session };
        if (!budget.take([entry])) break;
        this.index.mark(id);
        entries.push(entry);
      }
      for (const key of keys) {
        const entry = this.index.entry(key);
        if (entry) entries.push(entry);
      }
    }
    if (first || !page) {
      const { headings, marker } = projectHeadings(this.index.headings(), key =>
        journal.entries.has(key) || keys.has(key), budget);
      entries.push(...headings, marker);
    }
    journal.commit(entries);
  }

  change(key: string, session?: CliSession) {
    const { journal, archived } = this.options;
    const before = this.index.get(key)?.key;
    const entries: CliDirectoryEntry[] = [];
    const removals: DirectoryRemoval[] = [];
    if (!session || session.archived !== archived || session.backing || session.phoneId !== this.options.phoneId) {
      this.index.remove(key);
      removals.push({ key, reason: session ? 'outOfScope' : 'deleted' });
    } else {
      this.upsert(session);
      this.index.mark(key);
      entries.push({ key, kind: 'session', value: session });
    }
    for (const id of new Set([before, this.index.get(key)?.key])) {
      if (!id) continue;
      const heading = this.index.entry(id);
      if (heading) entries.push(heading);
      else removals.push({ key: id, reason: 'outOfScope' });
    }
    return journal.commit(entries, removals);
  }
}
