import { hostedEventsFixture } from "../scripts/hosted-ws-fixture.mjs";
import type { BrowserContext } from "@playwright/test";
import type { ModelSettingsSnapshot } from "../src/pages/codexGui/threadModelSettings";
import type { ModelSelection } from "../../../shared/conversation/modelSelection";
import type { QueueSnapshot } from "../src/pages/codexGui/queueJournal";
import type { RequestSpeed } from '../../../shared/remote-chat/composer';
import type { Model, ThreadTokenUsage } from '../../../shared/conversation/types';

export function modelSettingsBackend(liveUpdate?: ModelSettingsSnapshot["liveUpdate"]) {
  const saved = new Map<string | null, ModelSettingsSnapshot>();
  const events = hostedEventsFixture();
  const sends: Record<string, unknown>[] = [];
  const contextDefaults: Record<string, number> = { first: 128_000, second: 400_000 };
  const contextOverrides: Record<string, number> = {};
  const usage: (() => void)[] = [];
  const pendingModels: (() => void)[] = [];
  let modelsPaused = false;
  let modelsEmpty = false;
  let cacheFailed = false;
  let modelRequests = 0;
  let discoveryRequests = 0;
  let officialAccount: string | undefined;
  const discovery: { source: string; refreshId: string; accountId: string }[] = [];
  let availableModels: string[] | undefined;
  const speeds = new Map<string | null, RequestSpeed>();
  let queue: QueueSnapshot = { revision: 0, threads: {} };
  // Opening the picker can race the first history read. Return the same state as the live events.
  const running = new Set<string>();
  const liveTurn = { id: "live", status: "inProgress", items: [] };
  const tokenUsageByThread = new Map<string, ThreadTokenUsage>();
  const thread = (id: string) => ({ id, cwd: "", name: id === 'a' ? '本周工作计划' : '下周工作安排',
    preview: id, updatedAt: 1, turns: running.has(id) ? [liveTurn] : [], tokenUsage: tokenUsageByThread.get(id) });
  const models: Model[] = ["first", "second"].map((model, index) => ({ id: model, model,
    displayName: index === 0 ? "模型一" : "模型二", isDefault: index === 0, defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh"].map((reasoningEffort) =>
      ({ reasoningEffort, description: "" })),
  }));
  async function attach(context: BrowserContext) {
    await events.route(context);
    await context.route("**/__codex_switch__/api/invoke", async (route) => {
      const { command, args } = route.request().postDataJSON() as {
        command: string; args: { threadId?: string; selection: ModelSelection;
          connectionId: string; watchId: string; input: { operation: string } | null;
          request: Record<string, unknown>; snapshot: QueueSnapshot; speed: RequestSpeed;
          model: string; capacity: number | null };
      };
      let result: unknown = {};
      const threadId = args.threadId ?? null;
      if (command === "codex_gui_connect") result = [];
      if (command === "codex_gui_cli_status") result = { version: "0.1.0" };
      if (command === "codex_gui_scheduled_tasks" || command === "list_official_plugins") result = [];
      if (command === "codex_gui_git") {
        result = { cwd: "", branch: null, branches: [], changedFiles: 0, isWorktree: false };
      }
      if (command === 'codex_gui_account_selection' && officialAccount) {
        result = { kind: 'account', id: officialAccount };
      }
      if (command === "codex_gui_auto_switch_settings") result = { enabled: false, switchOnQuotaExhaustion: true,
        minimumRemainingPercent: 0, mode: "sequential", fallbackProviderId: null, accounts: [] };
      if (command === "codex_gui_set_model_context") {
        if (args.capacity === null) delete contextOverrides[args.model];
        else contextOverrides[args.model] = args.capacity;
      }
      if (["codex_gui_model_context_settings", "codex_gui_set_model_context"].includes(command)) {
        result = { defaults: contextDefaults, overrides: contextOverrides, usingCachedDefaults: false };
      }
      if (command === 'codex_gui_set_request_speed') {
        speeds.set(threadId, args.speed);
        events.push({ name: 'codex-gui-request-settings-changed', payload: { threadId, speed: args.speed } });
      }
      if (command === 'codex_gui_set_request_speed' || command === 'codex_gui_request_settings') {
        const speed = speeds.get(threadId) ?? 'normal';
        result = { threadId, speed, fastModeEnabled: speed !== 'normal', fastModeAvailable: true };
      }
      if (command === "codex_gui_queue_read") result = queue;
      if (command === "codex_gui_queue_save") {
        if (args.snapshot.revision !== queue.revision) {
          await route.fulfill({ json: { ok: false, error: '待发送消息已在另一窗口更新，请重新打开聊天。' } });
          return;
        }
        queue = { ...args.snapshot, revision: queue.revision + 1 };
        events.push({ name: 'codex-gui-queue-changed', payload: queue.revision });
        result = queue;
      }
      if (command === "codex_gui_model_settings") {
        result = saved.get(threadId) ?? { threadId, selection: null, revision: 0 };
      }
      if (command === "codex_gui_set_model_settings") {
        const snapshot = { threadId, selection: args.selection, revision: (saved.get(threadId)?.revision ?? 0) + 1, liveUpdate };
        saved.set(threadId, snapshot);
        events.push({ name: "codex-gui-model-settings-changed", payload: snapshot });
        result = snapshot;
      }
      if (command === "codex_gui_request") {
        const request = args.request;
        let data: unknown = {};
        if (request.operation === "goals") data = { goals: [] };
        if (request.operation === "recoveryList") data = { batchId: "", candidates: [] };
        if (request.operation === "plugins") data = { marketplaces: [], marketplaceLoadErrors: [] };
        if (request.operation === "models") {
          const query = request.discovery as typeof discovery[number] | undefined;
          if (query) discovery.push(query);
          if (query?.source === 'cancel') {
            await route.fulfill({ json: { ok: true, result: { data: null } } });
            return;
          }
          modelRequests++;
          if (request.cacheOnly && cacheFailed) {
            await route.fulfill({ json: { ok: false, error: "Model cache unavailable" } });
            return;
          }
          if (!request.cacheOnly) discoveryRequests++;
          if (modelsPaused && query?.source !== 'admin') {
            await new Promise<void>(resolve => pendingModels.push(resolve));
          }
          data = { data: modelsEmpty ? [] : models.filter(model =>
            !availableModels || availableModels.includes(model.model)), nextCursor: null };
          if (query?.source === 'admin') data = { data: [models[0], {
            ...models[1], id: 'backup', model: 'backup', displayName: '备用模型',
          }], nextCursor: null };
        }
        if (request.operation === "list") data = { data: [thread("a"), thread("b")], nextCursor: null };
        if (["read", "resume", "start"].includes(String(request.operation))) {
          if (request.operation === 'start') speeds.set('created', speeds.get(null) ?? 'normal');
          data = { thread: thread(String(request.threadId ?? "created")) };
        }
        if (request.operation === "send" || request.operation === 'sendBatch') {
          sends.push(request); data = { turn: { id: "reply", status: "completed", items: [] } };
        }
        if (request.operation === "steer") sends.push(request);
        result = { data };
      }
      // Report unavailable push updates so the picker exercises the pending usage read below.
      if (command === 'set_gui_tool_watch' && (!args.input || args.input.operation === 'usageSummary')) {
        events.watch(args, () => undefined);
      }
      if (command === "codex_gui_usage_summary") {
        await new Promise<void>((resolve) => usage.push(resolve));
        result = { totalTokens: 123, estimatedCostUsd: 0 };
      }
      await route.fulfill({ json: { ok: true, result } });
    });
  }
  return { attach, sends, saved, contextDefaults, contextOverrides, queue: () => queue,
    updateQueue: (threads: QueueSnapshot['threads'], notify = true) => {
      queue = { revision: queue.revision + 1, threads: structuredClone(threads) };
      if (notify) events.push({ name: 'codex-gui-queue-changed', payload: queue.revision });
    },
    availableModels: (ids?: string[]) => { availableModels = ids; },
    contextUsage: (threadId: string, tokenUsage: ThreadTokenUsage) => {
      tokenUsageByThread.set(threadId, tokenUsage);
      events.push({ name: 'codex-gui-event',
        payload: { method: 'thread/tokenUsage/updated', params: { threadId, tokenUsage } } });
    },
    discoveryRequests: () => discoveryRequests,
    discovery, changeAccount: (id: string) => {
      officialAccount = id;
      events.push({ name: 'codex-gui-account-changed', payload: { kind: 'account', id } });
    },
    modelRequests: () => modelRequests, pauseModels: () => { modelsPaused = true; },
    emptyModels: (empty: boolean) => { modelsEmpty = empty; },
    failCache: () => { cacheFailed = true; },
    addModel: (model: string | Model) => models.push(typeof model === 'string'
      ? { ...models[0], id: model, model, displayName: model, isDefault: false } : model),
    releaseModels: () => { modelsPaused = false; pendingModels.splice(0).forEach((resolve) => resolve()); },
    startTurn: (threadId: string) => {
      running.add(threadId);
      const payload = { method: "turn/started", params: { threadId, turn: liveTurn } };
      events.push({ name: "codex-gui-event", payload });
    },
    releaseUsage: () => usage.splice(0).forEach(resolve => resolve()),
  };
}
