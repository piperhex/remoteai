import type { Page } from '@playwright/test';
import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';

/** Run the hosted listener adapters over their regular HTTP interface using the harness's port registry. */
export async function mockHostedMappingServer(page: Page) {
  const streams = new Map<string, { token: string; events: never[] }>();
  await hostedEventsFixture({ streams }).route(page);
  await page.exposeFunction('registerHostedMappingStream', (id: string) => {
    streams.set(id, { token: 'fixture', events: [] });
  });
  await page.route('**/e2e/port-forwarding-harness.html?*', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace('</head>',
      '<meta name="codex-switch-runtime" content="hosted"></head>');
    await route.fulfill({ response, body });
  });
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    const success = (result: unknown) => Response.json({ ok: true, result });
    window.fetch = async (url, init) => {
      if (typeof url !== 'string' || !url.startsWith('/__codex_switch__/')) return fetch(url, init);
      const { action, command, args, id } = JSON.parse(String(init?.body));
      const { invoke } = (window as unknown as {
        __TAURI_INTERNALS__: { invoke(command: string, args: object): Promise<unknown> };
      }).__TAURI_INTERNALS__;
      if (url.endsWith('/api/invoke')) return success(await invoke(command, args));
      const local = (request: object) => invoke('codex_gui_terminal_link', { request });
      if (action === 'open' && command === 'hosted_mapping_open') {
        const result = await local(args.request) as { id: string };
        await (window as unknown as { registerHostedMappingStream(id: string): Promise<void> })
          .registerHostedMappingStream(result.id);
        return success({ id: result.id, token: 'fixture', result });
      }
      if (action === 'close') {
        return success(await local({ type: id.startsWith('udp-') ? 'udpClose' : 'stop', scope: id }));
      }
      if (command !== 'hosted_mapping_request') throw new Error('Unexpected hosted request');
      return success(await local({ ...args.request, scope: id }));
    };
  });
}
