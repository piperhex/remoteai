import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { activeSession, appendSwitch, replaceLink, sessionLink, validThreadLinks }
  from '../../../shared/cli-gui/threadLinks';
import type { AgentSession, ThreadLink, ThreadSwitch } from '../../../shared/cli-gui/types';

/** The private worker owns all link updates. Store only session IDs and boundaries, never transcript copies. */
export class ThreadLinks {
  private loaded?: Promise<ThreadLink[]>;
  private pending: Promise<void> = Promise.resolve();
  private readonly path: string;
  constructor(private readonly root: string) {
    this.path = join(root, 'thread-links-v1.json');
  }

  read() {
    this.loaded ??= this.load().catch(error => { this.loaded = undefined; throw error; });
    return this.loaded;
  }

  private async load(): Promise<ThreadLink[]> {
    try {
      const links = JSON.parse(await readFile(this.path, 'utf8')) as ThreadLink[];
      if (!validThreadLinks(links)) throw new Error('client.cliGui.historyFailed');
      return links;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      if (error instanceof SyntaxError) throw new Error('client.cliGui.historyFailed');
      throw error;
    }
  }

  async assertActive(session: AgentSession, revision?: number) {
    const link = sessionLink(await this.read(), session);
    if (link ? activeSession(link).engine !== session.engine || link.segments.length !== revision
      : revision !== undefined) {
      throw new Error('client.cliGui.busy');
    }
  }

  change(request: ThreadSwitch, inspect: () => Promise<number | undefined>) {
    const write = this.pending.then(async () => {
      const links = await this.read();
      const next = appendSwitch(links, request, await inspect());
      const updated = replaceLink(links, next);
      if (!validThreadLinks(updated)) throw new Error('client.cliGui.historyFailed');
      await mkdir(this.root, { recursive: true });
      const temporary = this.path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, JSON.stringify(updated), { mode: 0o600 });
        await rename(temporary, this.path);
      } catch (error) {
        await unlink(temporary).catch(() => {});
        throw error;
      }
      this.loaded = Promise.resolve(updated);
      return next;
    });
    this.pending = write.then(() => {}, () => {});
    return write;
  }
}
