import { uiText } from "../../../../../shared/localization/uiText";
import { guiApi } from "../../../../../shared/conversation/api";
import type { ListResponse, Model } from "../../../../../shared/conversation/types";
import { ModelCatalogTimeout, withModelCatalogTimeout } from "./modelCatalogTimeout";
import { readUpstreamCatalog, type UpstreamCatalog } from "./officialCatalog";
import { MODEL_CATALOG_ERROR } from "../../../../../shared/remote-chat/composer";
import type { GuiAccountSelection } from "../../../../../shared/remote-chat/guiAccounts";
import { ProviderCatalogSync } from "./providerCatalogSync";

const MAX_CATALOG_PAGES = 100;
export const MODEL_CATALOG_RETRY_MS = 3000;
const MAX_RETRY_DELAY_MS = 30_000;

interface CatalogHost {
  ready: () => boolean;
  accept: (models: Model[]) => void | Promise<void>;
  syncing?: (value: boolean) => void;
  failed?: (message: string) => void;
  recovered?: () => void;
  timedOut?: (message: string) => void;
}

type ModelSource = Model[] | UpstreamCatalog | null;

/** Passive reads share work. A source change or an explicit retry supersedes it. */
export class GuiModelCatalog {
  private active = true;
  private generation = 0;
  private pending?: Promise<void>;
  private attempt?: AbortController;
  private expired = false;
  private invalid = false;
  private cacheOnly = false;
  private switching = 0;
  private accountRevision?: number;
  private fingerprint?: string;
  private providerSource?: () => Promise<ModelSource>;
  private readonly providerSync = new ProviderCatalogSync();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryDelay = MODEL_CATALOG_RETRY_MS;
  constructor(private readonly host: CatalogHost) {}

  setProviderSource(source: () => Promise<ModelSource>) { this.providerSource = source; }
  get timedOut() { return this.expired; }
  private markInvalid() { this.generation++; this.invalid = true; this.host.syncing?.(true); }
  guard() { const generation = this.generation; return () => !this.invalid && generation === this.generation; }

  async ready() {
    // A refresh of the same source must not hide an already usable catalog.
    while (this.pending && (this.invalid || !this.fingerprint)) await this.pending;
    if (this.invalid || this.switching) throw new Error(uiText("client.conversation.modelsAreSyncingPleaseTryAgainShortly"));
  }

  /** Remote reads can recover a failed host without reconnecting or invalidating a usable catalog. */
  async recover() {
    if (this.invalid && !this.cacheOnly && !this.expired && !this.pending && !this.switching) await this.loadCurrent();
    await this.ready();
  }

  /** Only the routing change is exclusive. Another switch can supersede the resulting discovery. */
  async switchSource<T extends (GuiAccountSelection & { revision?: number }) | void>(
    switchAccount: () => Promise<T>,
  ): Promise<T> {
    if (this.switching) throw new Error(uiText("client.conversation.switchingAccountsPleaseTryAgainShortly"));
    this.switching++;
    this.cancelSource();
    try {
      const saved = await switchAccount();
      if (saved?.revision !== undefined) this.accountRevision = saved.revision;
      return saved;
    } finally {
      this.switching--;
      void this.refresh().catch(() => { /* The picker reports discovery failures independently of routing. */ });
    }
  }

  /** A hosted event can arrive after its switch command has already started discovery. */
  accountChanged(revision?: number) {
    if (revision !== undefined && this.accountRevision !== undefined && revision <= this.accountRevision) return;
    this.accountRevision = revision;
    if (!this.switching) return this.invalidate();
  }

  /** Connections restore local data without starting discovery or failure retries. */
  restore = (): Promise<void> => {
    this.cancelSource(); this.cacheOnly = true;
    return this.loadCurrent();
  };

  refresh = (): Promise<void> => {
    this.cancelLoad();
    this.cacheOnly = false;
    this.retryDelay = MODEL_CATALOG_RETRY_MS;
    return this.loadCurrent();
  };

  private loadCurrent = (): Promise<void> => {
    if (!this.active || !this.host.ready() || this.switching) return Promise.resolve();
    if (this.pending) return this.pending;
    this.clearRetry();
    this.expired = false;
    this.host.failed?.("");
    const controller = this.attempt = new AbortController();
    const { signal } = controller;
    let release!: () => void;
    const usable = new Promise<void>(resolve => { release = resolve; });
    const backup = async (models: Model[]) => {
      await this.accept(models, signal);
      if (signal.aborted) return;
      this.pending = undefined;
      this.host.recovered?.();
      release();
    };
    const done = this.load(signal, this.cacheOnly, backup).then(retry => {
      if (signal.aborted) return;
      if (!this.invalid) this.host.recovered?.();
      if (retry) this.scheduleRetry();
      else this.retryDelay = MODEL_CATALOG_RETRY_MS;
    }, error => {
      if (signal.aborted) return;
      if (this.expired) this.host.timedOut?.(error.message);
      else if (!this.cacheOnly) this.scheduleRetry();
      else this.host.syncing?.(false);
      throw error;
    }).finally(() => {
      if (this.attempt === controller) { this.pending = undefined; this.attempt = undefined; }
      controller.abort();
    });
    return this.pending = Promise.race([done, usable]);
  };

  private cancelLoad() {
    this.attempt?.abort();
    this.attempt = undefined; this.pending = undefined;
    this.clearRetry(); this.providerSync.invalidate();
  }

  private cancelSource() {
    this.cancelLoad();
    this.markInvalid();
  }

  invalidate = () => {
    this.markInvalid(); return this.refresh();
  };
  activate = () => { this.active = true; };
  suspend = () => {
    this.active = false; this.cancelSource(); this.host.failed?.("");
  };

  private clearRetry() { clearTimeout(this.retryTimer); this.retryTimer = undefined; }

  private scheduleRetry() {
    if (this.cacheOnly || !this.active || !this.host.ready() || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.loadCurrent().catch(() => { /* The catalog error remains visible while recovery continues. */ });
    }, this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_DELAY_MS);
  }

  private async accept(models: Model[], signal: AbortSignal) {
    if (signal.aborted) return;
    const fingerprint = JSON.stringify(models);
    if (!this.invalid && fingerprint === this.fingerprint) return;
    this.markInvalid();
    await withModelCatalogTimeout(Promise.resolve(this.host.accept(models)), signal);
    if (signal.aborted) return;
    this.fingerprint = fingerprint;
    this.invalid = !models.length;
    this.host.syncing?.(false);
  }

  private async load(signal: AbortSignal, cacheOnly: boolean, backup: (models: Model[]) => Promise<void>) {
    try {
      const { models, retry } = await withModelCatalogTimeout(this.readModels(signal, cacheOnly, backup), signal);
      if (signal.aborted) return;
      // The CLI can return an empty list after discovery times out; it is not a catalog update.
      if (!models.length && !cacheOnly) throw new Error(uiText(MODEL_CATALOG_ERROR));
      await this.accept(models, signal);
      return retry;
    } catch (error) {
      if (signal.aborted) return;
      if (cacheOnly) {
        await withModelCatalogTimeout(Promise.resolve(this.host.accept([])), signal);
        if (signal.aborted) return;
      }
      const timeout = !cacheOnly && error instanceof ModelCatalogTimeout ? error : undefined;
      this.expired = Boolean(timeout);
      this.host.failed?.(timeout?.message ?? uiText(MODEL_CATALOG_ERROR));
      throw error;
    }
  }

  private async readModels(signal: AbortSignal, cacheOnly: boolean, backup: (models: Model[]) => Promise<void>) {
    const configured = this.providerSource ? await this.providerSource() : null;
    if (signal.aborted) return { models: [], retry: false };
    if (Array.isArray(configured)) {
      const updated = configured.length && !cacheOnly ? await this.providerSync.refresh(signal) : true;
      return { models: configured, retry: !updated };
    }
    if (configured && !cacheOnly) {
      return { models: await readUpstreamCatalog(configured, signal, backup), retry: false };
    }
    return { models: await this.readPages(signal, cacheOnly), retry: false };
  }

  private async readPages(signal: AbortSignal, cacheOnly: boolean) {
    let cursor: string | undefined;
    const models: Model[] = [];
    const cursors = new Set<string>();
    let pages = 0;
    do {
      const response = await guiApi.request<ListResponse<Model>>({ operation: "models", cursor,
        ...(cacheOnly ? { cacheOnly: true } : {}) });
      if (signal.aborted) return models;
      models.push(...response.data);
      cursor = response.nextCursor || undefined;
      if (cursor && (cursors.has(cursor) || ++pages >= MAX_CATALOG_PAGES)) {
        throw new Error(uiText("client.conversation.couldNotUpdateTheModelListPleaseTryAgainShortly"));
      }
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return models;
  }
}
