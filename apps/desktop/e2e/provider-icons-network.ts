import { expect, type CDPSession, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const cleanups = new WeakMap<Page, () => Promise<void>>();
interface PausedRequest {
  requestId: string;
  request: { url: string; headers: Record<string, string>; postData?: string };
}

function trackRequests(page: Page, cdp: CDPSession, respond: (event: PausedRequest) => Promise<void>) {
  const pending = new Set<Promise<unknown>>();
  const failures: unknown[] = [];
  const handle = (event: PausedRequest) => {
    const task = respond(event);
    pending.add(task);
    void task.then(() => pending.delete(task), error => { failures.push(error); pending.delete(task); });
  };
  cdp.on('Fetch.requestPaused', handle);
  cleanups.set(page, async () => {
    cdp.off('Fetch.requestPaused', handle);
    await Promise.allSettled(pending);
    await cdp.send('Fetch.disable');
    await cdp.detach();
    expect(failures).toEqual([]);
  });
}

export async function finishIconNetwork(page: Page) {
  await cleanups.get(page)?.();
  cleanups.delete(page);
}

// The hosted client decodes ICO files and returns only PNG data URLs to the browser.
async function hostedIcons(page: Page, deepseek: Buffer, volcengine: Buffer) {
  const deepseekPng = await page.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    return canvas.toDataURL('image/png');
  }, `data:image/x-icon;base64,${deepseek.toString('base64')}`);
  const volcenginePng = `data:image/png;base64,${volcengine.toString('base64')}`;
  return new Map([
    ['https://www.deepseek.com/favicon.ico', deepseekPng],
    ['https://portal.volccdn.com/obj/volcfe/misc/favicon.png', volcenginePng],
  ]);
}

// Playwright's route interception aborts any URL ending in /favicon.ico, including <img> requests.
// A separate CDP session keeps those real image requests intact while serving deterministic fixtures.
export async function setupIconNetwork(page: Page, mode: string) {
  await page.unrouteAll();
  const cdp = await page.context().newCDPSession(page);
  const deepseek = await readFile(new URL('./fixtures/provider-icons/deepseek.ico', import.meta.url));
  const volcengine = await readFile(new URL('./fixtures/provider-icons/volcengine.png', import.meta.url));
  const hosted = mode === 'hosted' ? await hostedIcons(page, deepseek, volcengine) : null;
  const respond = (requestId: string, body: Buffer | string, contentType: string) => cdp.send('Fetch.fulfillRequest', {
    requestId, responseCode: 200, body: Buffer.from(body).toString('base64'),
    responseHeaders: [{ name: 'Content-Type', value: contentType }],
  });
  trackRequests(page, cdp, async ({ requestId, request }) => {
    const url = new URL(request.url);
    if (hosted && url.protocol === 'https:') {
      await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      throw new Error(`The hosted page requested an external icon directly from ${url.hostname}`);
    }
    if (url.hostname === 'offline.example.test') {
      await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }); return;
    }
    if (url.hostname === 'www.deepseek.com' || url.hostname === 'portal.volccdn.com') {
      const headers = Object.keys(request.headers).map(name => name.toLowerCase());
      expect(headers).not.toContain('referer'); expect(headers).not.toContain('x-private');
      if (url.hostname === 'www.deepseek.com') {
        expect(request.url).toBe('https://www.deepseek.com/favicon.ico');
        await respond(requestId, deepseek, 'image/x-icon');
      } else await respond(requestId, volcengine, 'image/png');
      return;
    }
    if (url.pathname === '/auth/me') {
      await respond(requestId, JSON.stringify({ id: 'alice', role: 'user' }), 'application/json'); return;
    }
    const call = JSON.parse(request.postData ?? '{}') as { command: string; args: Record<string, unknown> };
    if (hosted && call.command === 'hosted_image_load') {
      const result = hosted.get(String(call.args.url));
      await respond(requestId, JSON.stringify({ ok: !!result, result }), 'application/json');
      expect(call.args).toEqual({ url: expect.any(String) });
      expect([...hosted.keys(), 'https://offline.example.test/favicon.ico', 'https://offline.example.test/favicon.png'])
        .toContain(call.args.url);
      return;
    }
    const result = await page.evaluate(({ command, args }) => (
      window as unknown as { marketInvoke: (command: string, args: Record<string, unknown>) => Promise<unknown> }
    ).marketInvoke(command, args), call);
    await respond(requestId, JSON.stringify({ ok: true, result }), 'application/json');
  });
  await cdp.send('Fetch.enable', { patterns: [
    'https://www.deepseek.com/*', 'https://portal.volccdn.com/*', 'https://offline.example.test/*',
    '*/__codex_switch__/api/invoke', '*/auth/me',
  ].map(urlPattern => ({ urlPattern, requestStage: 'Request' as const })) });
}
