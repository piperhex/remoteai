import type { Page } from '@playwright/test';
import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';
import { nativeShell } from './cli-gui-support';

interface Input { operation: string; sessionId?: string }
interface Options {
  native?: boolean;
  snapshot: (input: Input) => unknown;
  invoke: (command: string, args: Record<string, unknown>) => unknown;
}

/** Exercise the renderer's normal subscriptions while keeping manual reads separately observable. */
export async function diagnosticsUpdates(page: Page, options: Options) {
  const events = hostedEventsFixture();
  const subscriptions = new Map<string, Input>();
  const commands: string[] = [];
  if (options.native) await nativeShell(page);
  else await events.route(page);
  const emit = (watchId: string, data: unknown) => page.evaluate(detail => {
    Reflect.get(window, 'emitNativeTestEvent')('gui-tool-updated', detail);
  }, { watchId, data });
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    commands.push(command);
    let result: unknown;
    if (command === 'set_gui_tool_watch') {
      const { watchId, input } = args;
      if (input) subscriptions.set(watchId, input);
      else subscriptions.delete(watchId);
      if (!options.native) events.watch(args, options.snapshot);
      else if (input) await emit(watchId, options.snapshot(input));
    } else result = await options.invoke(command, args ?? {});
    await route.fulfill({ json: { ok: true, result } });
  });
  return {
    commands,
    count: (operation: string) => [...subscriptions.values()].filter(input => input.operation === operation).length,
    async push(operation: string, data: unknown) {
      if (!options.native) return events.pushWatch(operation, data);
      for (const [id, input] of subscriptions) if (input.operation === operation) await emit(id, data);
    },
  };
}

export function sessions(requestCount: number) {
  return [{ id: 'active', title: 'Session ' + requestCount, client: 'codex_switch_gui',
    connectedAt: 1, lastSeenAt: requestCount, activeRequests: 1, requestCount, totalTokens: 0,
    inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedTokens: 0 }];
}
