import { MAX_ATTACHMENTS } from '../../../shared/conversation/attachmentTypes';
import type { PaseoAgent, PaseoAgentHandle, PaseoClient } from '@getpaseo/client';
import type { CliCatalog, CliChange, CliHistory, CliRequest, ExternalEngine } from '../../../shared/cli-gui/types';
import { CliQueues } from './queue';
import { CliDirectory } from './directory';
import { CliRuntime } from './runtime';
import { permission, session } from './mapping';
import { CliWorkspaces } from './workspaces';
import { agentDirectory, projectConfiguration, projectPrompt } from './project';
import { claudeAccountEnvironment, selectedClaudeAccount } from './claudeAccounts';
import { cliRequestEffort } from '../../../shared/cli-gui/modelSelection';
import { cliImages, CliImages } from './images';
import { CliImageHistory } from './imageHistory';
import { boundedCliHistory } from '../../../shared/cli-gui/historyWindow';
import { CliDetailTransfers } from './detailTransfers';
import { ThreadLinks } from './threadLinks';
import { sessionLink, switchEngine } from '../../../shared/cli-gui/threadLinks';

// Only the host resolves a conversation mention. The public request has no snapshot field.
type PreparedSend = Extract<CliRequest, { action: 'send' }> & { referenceContext?: string; phoneContext?: string };

const OWNERSHIP = { remoteai: 'cli-gui' };
const HISTORY_PAGE_SIZE = 100;
// Claude's native replay omits image-only entries. This protocol marker retains the row;
// our saved original text is restored before presentation, including the empty string.
const IMAGE_ONLY_PROMPT = '[image]';

export class CliService {
  private watches = new Map<string, () => void>();
  private mutations = new Map<string, Promise<unknown>>();
  private operations = 0;
  private maintaining = false;
  private workspaces: CliWorkspaces;
  private images: CliImages;
  private imageHistory: CliImageHistory;
  private readonly directory: CliDirectory;
  private readonly detailTransfers = new CliDetailTransfers();
  private readonly links: ThreadLinks;
  private readonly queues: CliQueues;
  private readonly queued = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;
  constructor(readonly runtime: Pick<CliRuntime, 'root' | 'status' | 'install' | 'connect' | 'close' | 'accountBridge'>,
    private changed: (change?: CliChange) => void) {
    this.directory = new CliDirectory({ session: (agent, engine) => this.session(agent, engine), changed });
    this.workspaces = new CliWorkspaces(runtime.root); this.images = new CliImages(runtime.root);
    this.imageHistory = new CliImageHistory(this.images);
    this.links = new ThreadLinks(runtime.root);
    this.queues = new CliQueues(runtime.root);
  }

  async request(request: CliRequest): Promise<unknown> {
    if (!['claude', 'gemini'].includes(request.engine)) throw new Error('client.cliGui.invalidRequest');
    if (request.action === 'status') {
      return { ...await this.runtime.status(request.engine), directorySyncV1: true, projectDirectoryV1: true,
        threadSwitchV1: true, fileAttachmentsV1: true, conversationReferencesV1: true, queueV1: true };
    }
    if (request.action === 'threadLinks') return this.links.read();
    if (request.action === 'install') return this.install(request.engine);
    if (this.maintaining) throw new Error('client.cliGui.busy');
    this.operations++;
    try {
      if ((await this.runtime.status(request.engine)).status === 'installing') throw new Error('client.cliGui.busy');
      return await this.execute(request);
    } finally { this.operations--; }
  }

  private async execute(request: CliRequest) {
    if (request.action === 'read' && request.detailChunk) return this.detailTransfers.read(request);
    const client = await this.runtime.connect();
    if (request.action === 'switchThread') return this.switchThread(client, request);
    if (request.action === 'syncList') return this.directory.request(client, request);
    if (request.action === 'catalog') {
      if (request.id) {
        const agent = await this.owned(client, request.engine, request.id);
        const bound = agent.current();
        if (bound?.labels.remoteaiClaudeAccount) {
          // The public SDK does not expose live model changes. Existing native sessions retain their model and account.
          const currentMode = bound.currentModeId ?? undefined;
          return { status: 'ready', models: [{ id: bound.model, label: bound.model, isDefault: true }],
            modes: currentMode ? [{ id: currentMode, label: currentMode }] : [], currentMode };
        }
        return { ...await this.catalog(client, request.engine, request.cwd, false),
          currentMode: bound?.currentModeId ?? undefined };
      }
      return this.catalog(client, request.engine, request.cwd);
    }
    if (request.action === 'list') return this.list(client, request);
    if (request.action === 'create') return this.create(client, request);
    if (request.action === 'read') return this.read(client, request);
    if (request.action === 'image') {
      await this.owned(client, request.engine, request.id);
      return this.images.load(request.id, request.source);
    }
    if (!('id' in request)) throw new Error('client.cliGui.invalidRequest');
    return this.serialized(request.id, async () => {
      const agent = await this.owned(client, request.engine, request.id);
      if (request.action === 'queue') {
        if (request.command === 'queueSendNow' || request.command === 'queueFlush') {
          if (agent.archivedAt || agent.status === 'running' || agent.pendingPermissions?.length) {
            throw new Error('client.cliGui.busy');
          }
          if (request.command === 'queueSendNow') {
            await this.queues.dispatch(request, item => this.send(agent, item, true), request.messageId);
          } else await this.queues.edit(request);
          await this.scheduleMessages(request.engine, request.id);
        } else {
          const draft = await this.queues.edit(request);
          this.changed({ engine: request.engine, id: request.id, history: true });
          return { draft };
        }
      } else if (request.action === 'send') {
        await this.send(agent, request);
      } else if (request.action === 'stop') {
        // The public SDK reload operation interrupts the turn and preserves the native session/history.
        await this.queues.hold(request);
        await agent.reload();
      } else if (request.action === 'archive') {
        if (agent.status === 'running' || agent.pendingPermissions?.length
          || (await this.queues.items(request)).length) {
          throw new Error('client.cliGui.busy');
        }
        await agent.archive();
        this.watches.get(agent.id)?.(); this.watches.delete(agent.id);
      } else if (request.action === 'approve') await this.approve(agent, request);
      await this.changedAgent(agent, request.engine);
      return { ok: true };
    });
  }

  private async switchThread(client: PaseoClient, request: Extract<CliRequest, { action: 'switchThread' }>) {
    const { source, target } = request;
    if (request.engine !== switchEngine(source, target)) throw new Error('client.cliGui.invalidRequest');
    // Always take both provider locks in the same order. A simultaneous send cannot cross the boundary.
    const keys = [...new Set([source, target].filter(value => value.engine !== 'codex').map(value => value.id))].sort();
    const write = () => this.links.change(request, async () => {
      let ordinal: number | undefined;
      for (const session of [source, target]) {
        if (session.engine === 'codex') continue;
        const agent = await this.owned(client, session.engine, session.id);
        if (agent.current?.()?.labels.remoteaiProject) throw new Error('client.cliGui.fixedEngine');
        if (agent.archivedAt || agent.status === 'running' || agent.pendingPermissions?.length
          || (await this.queues.items({ engine: session.engine, id: session.id })).length) {
          throw new Error('client.cliGui.busy');
        }
        if (session === source) ordinal = await this.imageHistory.nextOrdinal(agent) - 1;
        else if (!sessionLink(await this.links.read(), target) && await this.imageHistory.nextOrdinal(agent) !== 1) {
          throw new Error('client.cliGui.invalidRequest');
        }
      }
      return ordinal;
    });
    const link = await this.serialized(keys[0], () => keys.length === 2 ? this.serialized(keys[1], write) : write());
    this.changed({ linksChanged: true });
    return link;
  }

  private async scheduleMessages(engine: ExternalEngine, id: string) {
    if (!await this.queues.pending({ engine, id }) || this.closed || this.queued.has(id)) return;
    this.queued.set(id, setTimeout(() => { void this.deliverNext(engine, id); }, 900));
  }

  private async deliverNext(engine: ExternalEngine, id: string) {
    const target = { engine, id };
    this.operations++;
    try {
      await this.serialized(id, async () => {
        if (this.closed || this.maintaining || !await this.queues.pending(target)) return;
        const agent = await this.owned(await this.runtime.connect(), engine, id);
        if (agent.archivedAt || agent.status === 'error' || agent.status === 'closed') {
          await this.queues.hold(target);
          return;
        }
        if (agent.status !== 'idle' || agent.activeTurn || agent.pendingPermissions?.length) return;
        await this.queues.dispatch(target, item => this.send(agent, item, true));
        await this.changedAgent(agent, engine);
      });
    } catch {
      await this.queues.hold(target);
      this.changed({ ...target, history: true });
    } finally {
      this.operations--;
      this.queued.delete(id);
    }
    await this.scheduleMessages(engine, id);
  }

  private async send(agent: PaseoAgentHandle, request: PreparedSend, queued = false) {
    if (agent.current()?.labels.remoteaiPhoneId !== request.phone?.deviceId
      || (request.phone ? !request.phoneContext : request.phoneContext !== undefined)) {
      throw new Error('client.cliGui.invalidRequest');
    }
    const images = cliImages(request.images);
    await this.links.assertActive(request, request.revision);
    if (request.context && (typeof request.context !== 'string' || request.context.length > 128_000)) {
      throw new Error('client.cliGui.invalidRequest');
    }
    const attachments = request.attachments ?? [];
    if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS || attachments.some(item =>
      !item || typeof item.name !== 'string' || !item.name.trim() || typeof item.path !== 'string'
      || /[\x00-\x1f\x7f]/u.test(item.path) || (item.kind === 'conversation'
        ? !/^codex-thread:\/\/[^/\\]{1,200}$/u.test(item.path) || item.data !== undefined
        : !item.path))) throw new Error('client.cliGui.invalidRequest');
    const files = attachments.filter(item => item.kind !== 'conversation');
    if (files.length !== attachments.length) {
      if (typeof request.referenceContext !== 'string' || !request.referenceContext.trim()
        || request.referenceContext.length > 400_000) throw new Error('client.cliGui.historyFailed');
    } else if (request.referenceContext !== undefined) throw new Error('client.cliGui.invalidRequest');
    if (typeof request.text !== 'string' || (!request.text.trim() && !images.length && !attachments.length)
      || request.text.length > 1_000_000 || typeof request.messageId !== 'string'
      || !request.messageId.trim() || request.messageId.length > 200) throw new Error('client.cliGui.invalidRequest');
    if (agent.archivedAt || agent.pendingPermissions?.length) throw new Error('client.cliGui.busy');
    const message = projectPrompt(agent.current()?.labels.remoteaiProject, request.text, files);
    if (!queued && request.enqueue) {
      await this.queues.add(request);
      await this.scheduleMessages(request.engine, request.id);
      return;
    }
    if (agent.status === 'running' || (!queued && (await this.queues.items(request)).length)) {
      throw new Error('client.cliGui.busy');
    }
    await this.watch(agent);
    await this.configureMessage(agent, request);
    if (images.length || attachments.length || request.context
      || request.phoneContext || await this.images.has(request.id)) {
      const ordinal = await this.imageHistory.nextOrdinal(agent);
      await this.images.save(request.id, request.messageId,
        { text: request.text, images: request.images ?? [], attachments: request.attachments }, ordinal);
    }
    const text = request.engine === 'claude' && !message.trim() && images.length ? IMAGE_ONLY_PROMPT : message;
    const prompt = [text, request.referenceContext, request.context, request.phoneContext].filter(Boolean).join('\n');
    await agent.send(prompt, { messageId: request.messageId, ...(images.length ? { images } : {}) });
  }

  private async install(engine: ExternalEngine) {
    if (this.maintaining || this.operations) throw new Error('client.cliGui.busy');
    this.maintaining = true;
    try {
      if (this.watches.size) {
        const client = await this.runtime.connect();
        await this.ensureIdle(client);
        for (const unsubscribe of this.watches.values()) unsubscribe();
        this.watches.clear();
      }
      this.runtime.install(engine); return await this.runtime.status(engine);
    } finally { this.maintaining = false; }
  }

  private async ensureIdle(client: PaseoClient) {
    let cursor: string | undefined;
    do {
      const page = await client.agents.list({ filter: { labels: OWNERSHIP }, page: { limit: 200, cursor } });
      if (page.entries.some(entry => entry.agent.status === 'running' || entry.agent.pendingPermissions.length)) {
        throw new Error('client.cliGui.busy');
      }
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
  }

  private async configureMessage(agent: PaseoAgentHandle, request: Extract<CliRequest, { action: 'send' }>) {
    const native = agent.current();
    if (native?.labels.remoteaiClaudeAccount) {
      if (!native.model || request.model && request.model !== native.model) throw new Error('client.cliGui.invalidRequest');
      cliRequestEffort({ id: native.model, label: native.model }, request.effort);
      return;
    }
    const bridge = await this.runtime.accountBridge();
    const routeId = agent.current()?.labels.remoteaiRoute;
    if (!routeId) throw new Error('client.cliGui.accountUnavailable');
    if (request.engine === 'gemini' && native?.labels.remoteaiProject) await this.geminiProject(native);
    const previous = bridge.selection(routeId);
    const model = request.model ?? previous?.model;
    const models = await bridge.models();
    const chosen = models.find(entry => entry.id === model);
    if (!chosen) throw new Error('client.cliGui.accountUnavailable');
    const effort = cliRequestEffort(chosen,
      request.effort ?? (previous?.model === chosen.id ? previous.effort : undefined));
    await bridge.update(routeId, chosen.id, effort);
  }

  private async geminiProject(agent?: PaseoAgent | null) {
    if (agent?.provider !== 'gemini' || !agent.labels.remoteaiProject) return;
    const project = (await this.runtime.accountBridge()).project(agent.labels.remoteaiRoute);
    if (!project || project.workspace.cwd !== agent.cwd) throw new Error('client.cliGui.projectUnavailable');
    return project;
  }

  private async session(agent: PaseoAgent, engine: ExternalEngine) {
    const cwd = agent.labels.remoteaiProject ?? await this.workspaces.display(agent.cwd);
    if (agent.labels.remoteaiClaudeAccount) {
      return { ...session(agent, engine), cwd };
    }
    const bridge = await this.runtime.accountBridge();
    const route = bridge.selection(agent.labels.remoteaiRoute);
    const project = await this.geminiProject(agent);
    const permissions = project ? await Promise.all(agent.pendingPermissions.map(item => project.permission(item)))
      : undefined;
    return { ...session(agent, engine, permissions), ...route, metricsSessionId: agent.labels.remoteaiRoute, cwd };
  }

  private async serialized(id: string, work: () => Promise<unknown>) {
    const previous = this.mutations.get(id) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(work);
    this.mutations.set(id, current);
    try { return await current; }
    finally { if (this.mutations.get(id) === current) this.mutations.delete(id); }
  }

  private async owned(client: PaseoClient, engine: ExternalEngine, id: string) {
    if (!/^[\w-]{1,200}$/.test(id)) throw new Error('client.cliGui.invalidRequest');
    const agent = client.agents.ref(id);
    const snapshot = await agent.refresh();
    if (!snapshot || snapshot.agent.provider !== engine || snapshot.agent.labels.remoteai !== OWNERSHIP.remoteai) {
      throw new Error('client.cliGui.invalidRequest');
    }
    return agent;
  }

  private async catalog(client: PaseoClient, engine: ExternalEngine, cwd?: string, useSelection = true): Promise<CliCatalog> {
    cwd = await this.workspaces.directory(agentDirectory(cwd));
    await client.providers.refresh({ cwd, providers: [engine] });
    const snapshot = await client.providers.waitForReady({ cwd, timeoutMs: 30_000 });
    const provider = snapshot.entries.find(entry => entry.provider === engine);
    const native = useSelection && engine === 'claude' && await selectedClaudeAccount(this.runtime.root);
    const models = native ? (provider?.models ?? []).map(model => ({
      id: model.id, label: model.label, isDefault: model.isDefault,
    })) : await (await this.runtime.accountBridge()).models();
    return { status: provider?.status ?? 'unavailable', models, ...(!native && { usesGuiModels: true }),
      modes: provider?.modes?.map(mode => ({ id: mode.id, label: mode.label })) ?? [],
    defaultMode: provider?.defaultModeId ?? undefined };
  }

  private async list(client: PaseoClient, request: Extract<CliRequest, { action: 'list' }>) {
    const sessions = [];
    let cursor: string | undefined;
    do {
      const page = await client.agents.list({ filter: { labels: OWNERSHIP, includeArchived: request.archived },
        page: { limit: 200, cursor }, sort: [{ key: 'updated_at', direction: 'desc' }] });
      sessions.push(...await Promise.all(page.entries.filter(entry => entry.agent.provider === request.engine
        && entry.agent.labels.remoteaiPhoneId === request.phone?.deviceId
        && Boolean(entry.agent.archivedAt) === request.archived).map(entry => this.session(entry.agent, request.engine))));
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    return sessions;
  }

  private async create(client: PaseoClient, request: Extract<CliRequest, { action: 'create' }>) {
    const project = projectConfiguration(request);
    const local = agentDirectory(request.cwd);
    const discoveryCwd = await this.workspaces.directory(local);
    const catalog = await this.catalog(client, request.engine, discoveryCwd);
    const chosen = catalog.models.find(model => model.id === request.model);
    if (!chosen
      || request.mode && !catalog.modes.some(mode => mode.id === request.mode)) {
      throw new Error('client.cliGui.unavailable');
    }
    const effort = cliRequestEffort(chosen, request.effort);
    const labels = { ...OWNERSHIP, ...(request.backing && { remoteaiBacking: '1' }),
      ...(project.mcpServers && { remoteaiProject: request.cwd }),
      ...(request.phone && { remoteaiPhoneId: request.phone.deviceId }) };
    const binding = request.engine === 'claude' ? await selectedClaudeAccount(this.runtime.root) : null;
    if (binding) {
      const agent = await client.agents.create({ cwd: await this.workspaces.directory(local, true),
        labels: { ...labels, remoteaiClaudeAccount: binding.id }, env: claudeAccountEnvironment(binding),
        config: { provider: `claude/${request.model}`, modeId: request.mode, ...project } });
      const snapshot = await agent.refresh();
      if (!snapshot) throw new Error('client.cliGui.connectionFailed');
      await this.watch(agent); await this.changedAgent(agent, request.engine);
      return this.session(snapshot.agent, request.engine);
    }
    const bridge = await this.runtime.accountBridge();
    const providers = await client.providers.waitForReady({ cwd: discoveryCwd, timeoutMs: 30_000 });
    const nativeModels = providers.entries.find(entry => entry.provider === request.engine)?.models ?? [];
    const nativeModel = nativeModels.find(model => model.isDefault)?.id ?? nativeModels[0]?.id;
    if (!nativeModel) throw new Error('client.cliGui.unavailable');
    // CLI model aliases stay native; the private bridge selects the actual account model.
    const cwd = await this.workspaces.directory(local, true);
    const routeId = project.mcpServers && request.engine === 'gemini'
      ? await bridge.route(request.model, effort, { cwd, readOnly: request.mode === 'plan' })
      : await bridge.route(request.model, effort);
    const agent = await client.agents.create({ cwd,
      labels: { ...labels, remoteaiRoute: routeId }, env: bridge.environment(request.engine, routeId),
      config: { provider: `${request.engine}/${nativeModel}`, modeId: request.mode, ...project } });
    const snapshot = await agent.refresh();
    if (!snapshot) throw new Error('client.cliGui.connectionFailed');
    await this.watch(agent);
    await this.changedAgent(agent, request.engine);
    return this.session(snapshot.agent, request.engine);
  }

  private async watch(agent: PaseoAgentHandle) {
    if (this.watches.has(agent.id)) return;
    const unsubscribe = agent.timeline.subscribe(() => {
      const provider = agent.current()?.provider;
      if (provider === 'claude' || provider === 'gemini') this.changed({ engine: provider, id: agent.id, history: true });
    });
    this.watches.set(agent.id, unsubscribe);
    try { await unsubscribe.ready; }
    catch (error) { unsubscribe(); this.watches.delete(agent.id); throw error; }
  }

  private async changedAgent(agent: PaseoAgentHandle, engine: ExternalEngine) {
    const current = agent.current?.();
    if (current) this.directory.observe(await this.session(current, engine));
    this.changed({ engine, id: agent.id, history: true });
  }

  private async read(client: PaseoClient, request: Extract<CliRequest, { action: 'read' }>) {
    const agent = await this.owned(client, request.engine, request.id);
    if (!agent.archivedAt) await this.watch(agent);
    const page = await agent.timeline.refetch({ direction: request.cursor ? 'before' : undefined,
      cursor: request.cursor, limit: HISTORY_PAGE_SIZE, projection: 'projected' });
    if (page.error || !page.agent) throw new Error('client.cliGui.historyFailed');
    const linked = Boolean(sessionLink(await this.links.read(), request));
    const entries = await this.imageHistory.entries(agent, page, linked, await this.geminiProject(page.agent));
    const queue = await this.queues.items(request);
    const history: CliHistory = { session: await this.session(page.agent, request.engine), entries,
      ...(queue.length && { queue }),
      cursor: page.startCursor ?? undefined, hasOlder: page.hasOlder };
    if (!request.detailId) return request.previews ? boundedCliHistory(history).history : history;
    const item = entries.find(entry => entry.id === request.detailId);
    if (!item) throw new Error('client.cliGui.historyFailed');
    return this.detailTransfers.open(request, history, item);
  }

  private async approve(agent: PaseoAgentHandle, request: Extract<CliRequest, { action: 'approve' }>) {
    const pending = agent.pendingPermissions?.find(value => value.id === request.permissionId);
    if (!pending) throw new Error('client.cliGui.approvalExpired');
    const project = await this.geminiProject(agent.current?.());
    if (project && request.answers) throw new Error('client.cliGui.invalidRequest');
    const prompt = project ? await project.permission(pending) : permission(pending);
    const action = prompt.actions.find(value => value.id === request.actionId);
    if (!action) throw new Error('client.cliGui.invalidRequest');
    const selectedActionId = pending.actions?.length ? action.id : undefined;
    const response = action.behavior === 'allow' ? { behavior: 'allow' as const, selectedActionId,
      ...(request.answers ? { updatedInput: { ...pending.input, answers: request.answers } } : {}) }
      : { behavior: 'deny' as const, selectedActionId };
    await agent.respondToPermission({ requestId: pending.id, response });
  }

  async close() {
    this.closed = true;
    for (const timer of this.queued.values()) clearTimeout(timer);
    this.queued.clear();
    this.detailTransfers.close();
    this.directory.close();
    for (const unsubscribe of this.watches.values()) unsubscribe();
    this.watches.clear();
    await this.runtime.close();
  }
}
