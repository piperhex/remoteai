import { expect, test, type Page } from '@playwright/test';
import { enterDiscovery } from './mind-map-support';
import { body, capture, create, Directory, entry, marker, name, rows, startNotes, title } from './notes-support';

const markdown = '## 摄影笔记\n\n在**湖心亭**等日出，准备好三脚架。\n';
const maxNoteBytes = 16 * 1024 * 1024;

// The desktop webview delivers physical coordinates and a one-use grant for the dropped paths.
async function desktopDrops(page: Page) {
  await page.evaluate(({ content, limit }) => {
    type Handler = (event: { payload: unknown }) => void;
    type Args = {
      event: string; handler: number; eventId: number; request: { paths: string[]; mode: string; maxBytes: number };
    };
    const host = Reflect.get(window, '__TAURI_INTERNALS__') as {
      transformCallback: (handler: Handler) => number;
      invoke: (command: string, args: Args) => Promise<unknown>;
    };
    const invoke = host.invoke;
    const callbacks = new Map<number, Handler>();
    const events = new Map<number, string>();
    let id = 10;
    host.transformCallback = handler => { callbacks.set(++id, handler); return id; };
    host.invoke = async (command, args) => {
      if (command === 'plugin:event|listen' && args.event.startsWith('tauri://drag-')) {
        events.set(args.handler, args.event);
        return args.handler;
      }
      if (command === 'plugin:event|unlisten') events.delete(args.eventId);
      if (command === 'codex_gui_dropped_files') {
        if (args.request.maxBytes !== limit) throw new Error('Native read must enforce the Notes limit');
        if (args.request.mode !== 'remote' || args.request.paths[0] !== 'C:\\test\\摄影笔记.md') {
          throw new Error('Read outside the dropped path');
        }
        return { files: [{ name: '摄影笔记.md', mimeType: 'application/octet-stream', data: content }] };
      }
      return invoke(command, args);
    };
    Reflect.set(window, 'sendNoteDrop', (event: string) => {
      const rect = document.querySelector('.notes-editor')!.getBoundingClientRect();
      const x = (rect.left + 50) * devicePixelRatio, y = (rect.top + 80) * devicePixelRatio;
      for (const [handler, subscribed] of events) {
        if (subscribed !== 'tauri://drag-' + event) continue;
        callbacks.get(handler)?.({ payload: { paths: ['C:\\test\\摄影笔记.md'], position: { x, y } } });
      }
    });
  }, { content: Buffer.from(markdown).toString('base64'), limit: maxNoteBytes });
}

test.use({ deviceScaleFactor: 1.25 });
for (const mode of ['local', 'remote'] as const) {
  test(mode + ' receives a Tauri file drop over an open editor', async ({ page }) => {
    await startNotes(page, { mode, cloud: new Directory(), dark: mode === 'remote' });
    await enterDiscovery(page, mode);
    await desktopDrops(page);
    await entry(page).click();
    await create(page);
    await page.evaluate(() => Reflect.get(window, 'sendNoteDrop')('enter'));
    await expect(page.locator('.notes-drop')).toBeVisible();
    await capture(page, mode + '-drop');
    await page.evaluate(() => Reflect.get(window, 'sendNoteDrop')('drop'));
    await expect(page.locator('.notes-drop')).toBeHidden();
    await expect(title(page)).toHaveValue('摄影笔记');
    await expect(body(page).locator('strong')).toHaveText('湖心亭');
    await expect(rows(page)).toHaveCount(2);
    await capture(page, mode + '-dropped');
    await rows(page).filter({ hasText: name }).click();
    await expect(body(page)).toContainText(marker);
  });
}
