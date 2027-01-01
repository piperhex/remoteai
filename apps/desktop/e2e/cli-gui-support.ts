import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';
import type { Locator, Page } from '@playwright/test';
import { createCliGuiFixture, sidebarCodexThread, cliGitStatus } from './cli-gui-fixture';
import type { SideChatClient } from '../../../shared/conversation/sideChat/protocol';
import type { Thread } from '../../../shared/conversation/types';
import type { ReadRunningAgents } from '../../../shared/conversation/runningAgents/model';
import { runningFixtureMetrics } from './running-conversations-fixture';
import { explorerRequest } from './project-explorer-fixture';
import { sideChatModels, sideToolDetails } from './workspace-side-chat-fixture';

export const draftText = (input: Locator) => input.evaluate(node =>
  node instanceof HTMLTextAreaElement ? node.value : node.textContent ?? '');

const moreProjects = (page: Page) => page.getByRole('button', { name: '更多项目选项', exact: true });
export const projectPicker = (page: Page) => page.getByRole('button', {
  name: /^(选择项目文件夹|选择远程项目)/, includeHidden: true,
});

/** At large font sizes the same project controls move into a portal outside the composer. */
export async function showProjectControls(page: Page) {
  const more = moreProjects(page);
  if (!await more.isVisible()) return page.locator('[data-project-bar]:visible');
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
  return page.getByRole('dialog', { name: '更多项目选项', exact: true });
}

export async function openProjectMenu(page: Page) {
  await showProjectControls(page);
  await projectPicker(page).click();
}

export async function chooseFixtureProject(page: Page) {
  await openProjectMenu(page);
  await page.getByRole('menuitemradio', { name: 'Remote AI', exact: true }).click();
  const more = moreProjects(page);
  if (await more.isVisible() && await more.getAttribute('aria-expanded') === 'true') await more.press('Escape');
}

export async function localBackend(page: Page, ready = true,
  options: { sideChat?: SideChatClient; codexReady?: boolean; manualInstall?: boolean;
    threads?: Thread[]; readAgents?: ReadRunningAgents;
    watchAgents?: (watchId: string, ids?: string[]) => Promise<void> } = {}) {
  const fixture = createCliGuiFixture(ready, options);
  const modelRequests: { cacheOnly?: boolean }[] = [];
  const commands: string[] = [];
  const capacities = new Map<string, number | null>();
  const events = hostedEventsFixture();
  const unsubscribe = await options.sideChat?.subscribe(payload => events.push({ name: 'codex-gui-event', payload }));
  if (unsubscribe) page.once('close', unsubscribe);
  const stopCli = await fixture.transport.subscribe(change => {
    const payload = { method: 'cliGui/changed', params: change ?? {} };
    events.push({ name: 'codex-gui-event', payload });
    if (!page.isClosed()) void page.evaluate(event => {
      Reflect.get(window, 'emitNativeTestEvent')?.('codex-gui-event', event);
    }, payload).catch(error => { if (!page.isClosed()) throw error; });
  });
  page.once('close', stopCli);
  fixture.accounts.subscribe(() => events.push({ name: 'codex-gui-account-changed', payload: {} }));
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await events.route(page);
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args = {} } = route.request().postDataJSON();
    commands.push(command);
    let result: unknown = {};
    if (command === 'set_gui_tool_watch' && (!args.input || args.input.operation === 'runningAgents')) {
      await options.watchAgents?.(args.watchId, args.input?.threadIds);
    }
    if (options.sideChat && command === 'set_gui_tool_watch' && args.input?.operation === 'toolDetails') {
      events.watch(args, () => sideToolDetails(args.input));
    }
    if (options.threads && command === 'set_gui_tool_watch' && args.input?.operation === 'conversationMetrics') {
      const data = runningFixtureMetrics(args.input.threadId);
      if (args.connectionId) events.watch(args, () => data);
      else await page.evaluate(payload => {
        Reflect.get(window, 'emitNativeTestEvent')('gui-tool-updated', payload);
      }, { watchId: args.watchId, data });
    }
    if (options.threads && command === 'get_proxy_session_metrics') result = runningFixtureMetrics(args.threadId);
    if (command === 'get_dream_skin_theme_preview') {
      result = '/src-tauri/resources/dream-skin/presets/preset-doraemon-ocean-submarine/background.jpg';
    }
    if (command === 'cli_gui_request') result = await fixture.transport.request(args.request);
    if (command === 'codex_gui_cli_status') result = { version: (options.codexReady ?? ready) ? '0.150.0' : null };
    if (command === 'codex_gui_connect') result = [];
    if (options.sideChat && command === 'codex_gui_dictation_prepare') result = { sessionId: 'test-side-voice' };
    if (options.sideChat && command === 'codex_gui_dictation_transcribe') {
      if (!args.request.data || args.request.sessionId !== 'test-side-voice') throw new Error('Expected recorded audio');
      result = { text: '  帮我看看这个改动。  ' };
    }
    if (command === 'codex_gui_git') result = cliGitStatus(args.request.cwd);
    if (command === 'codex_gui_git_tool' && args.request.operation === 'changes') {
      result = { root: args.request.cwd, branch: 'main', head: null, files: [] };
    }
    if (command === 'codex_gui_queue_read') result = { revision: 0, threads: {} };
    if (command === 'codex_gui_queue_save') result = args.snapshot;
    if (command === 'codex_gui_context_settings') {
      const capacity = capacities.has(args.threadId) ? capacities.get(args.threadId) : 128000;
      result = { capacity, appliesNextTurn: true };
    }
    if (command === 'codex_gui_set_context_settings') {
      capacities.set(args.threadId, args.settings.capacity);
      result = { ...args.settings, update: 'nextTurn' };
    }
    if (command === 'codex_gui_model_settings') result = { threadId: null, selection: null, revision: 0 };
    if (command === 'codex_gui_request') {
      let data: unknown = { data: [], nextCursor: null };
      if (['projectDirectories', 'projectEntryAction'].includes(args.request.operation)) {
        data = await explorerRequest(args.request);
      }
      if (args.request.operation === 'sideChat') data = await options.sideChat?.request(args.request);
      if (options.sideChat && args.request.operation === 'toolDetails') data = sideToolDetails(args.request);
      if (args.request.operation === 'list') data = {
        data: options.threads ? (args.request.archived ? [] : options.threads) : fixture.codexThreads,
        nextCursor: null };
      if (['goalGet', 'goalSet', 'goalClear'].includes(args.request.operation)) data = fixture.codex(args.request);
      if (['read', 'resume', 'start', 'send'].includes(args.request.operation)) data = options.threads ? {
        thread: options.threads.find(thread => thread.id === args.request.threadId) ?? sidebarCodexThread }
        : fixture.codex(args.request);
      if (args.request.operation === 'models') {
        modelRequests.push(args.request);
        data = { data: options.sideChat ? sideChatModels(fixture.models(), page.url().includes('sideCatalog'))
          : fixture.models(), nextCursor: null };
      }
      if (args.request.operation === 'plugins') data = { marketplaces: [], marketplaceLoadErrors: [] };
      if (args.request.operation === 'runningAgents') data = await options.readAgents?.(args.request.threadIds) ?? [];
      if (args.request.operation === 'recoveryList') data = { batchId: 'fixture-empty', candidates: [] };
      result = { data };
    }
    if (command === 'codex_gui_usage_summary') result = { totalTokens: 0, estimatedCostUsd: 0,
      primaryRemainingPercent: null, primaryRemainingAggregated: false, providerEstimatedCost: null };
    await route.fulfill({ json: { ok: true, result } });
  });
  return { ...fixture, modelRequests, commands };
}

export async function nativeShell(page: Page) {
  await page.addInitScript(() => {
    let callbackId = 0;
    const callbacks = new Map<number, (event: unknown) => void>();
    const events = new Map<string, number[]>();
    Object.assign(window, { __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: (callback: (event: unknown) => void) => {
        callbacks.set(++callbackId, callback); return callbackId;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke: async (command: string, args: Record<string, unknown>) => {
        if (command === 'plugin:event|listen') {
          const name = String(args.event);
          events.set(name, [...events.get(name) ?? [], Number(args.handler)]); return ++callbackId;
        }
        if (command.startsWith('plugin:')) return null;
        const response = await fetch('/__codex_switch__/api/invoke', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command, args }) });
        const body = await response.json();
        if (!body.ok) throw new Error(body.error);
        return body.result;
      },
    }, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    emitNativeTestEvent: (event: string, payload: unknown) => {
      events.get(event)?.forEach(id => callbacks.get(id)?.({ event, id, payload }));
    } });
  });
}
