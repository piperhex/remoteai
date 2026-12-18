import { expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { editor, screenshot } from './mind-map-support';

export const archiveName = '团队计划';
export const topicName = '春季发布';
export type Archive = { name: string; buffer: Buffer; mimeType: string };
export const archive = (name: string, buffer: Buffer): Archive =>
  ({ name, buffer, mimeType: 'application/octet-stream' });

export async function xmindFixture(legacy = false) {
  const zip = new JSZip();
  zip.file('content.xml', [
    '<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0"><sheet><title>项目安排</title>',
    '<topic id="release" structure-class="org.xmind.ui.logic.right"><title>版本发布</title>',
    '<children><topics type="attached"><topic id="plan"><title>需求评审</title>',
    '<notes><plain>确定范围</plain></notes><labels><label>开发</label></labels></topic>',
    '<topic id="test"><title>上线验收</title></topic></topics></children></topic>',
    '<relationships><relationship end1="plan" end2="test"><title>下一步</title></relationship></relationships>',
    '</sheet></xmap-content>',
  ].join(''));
  if (!legacy) {
    zip.file('content.json', JSON.stringify([
      { id: 'one', title: '概览', rootTopic: { id: 'first', title: '产品计划' } },
      { id: 'two', title: '产品路线', rootTopic: { id: 'roadmap', title: topicName,
        structureClass: 'org.xmind.ui.logic.right', children: { attached: [
          { id: 'analysis', title: '用户调研', notes: { plain: { content: '对比三种方案' } }, labels: ['设计'] },
          { id: 'review', title: '方案评审', href: 'xmind:#first' },
          { id: 'launch', title: '正式上线' },
        ] } } },
    ]));
    zip.file('metadata.json', JSON.stringify({ activeSheetId: 'two' }));
  }
  return archive(legacy ? '归档项目.xmind' : archiveName + '.XMind',
    await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

export async function pickMap(page: Page, file: Archive, source?: string) {
  const button = source ? editor(page).locator(source) : page.locator('.mind-map-heading [aria-label="导入文件"]');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  expect(await chooser.element().getAttribute('accept')).toBe('.rmind,.xmind');
  await chooser.setFiles(file);
}

export async function browserDrop(page: Page, file: Archive, target: string, capture?: string) {
  const list = target === '#files';
  const node = list ? page.locator('.mind-map-rows') : editor(page).locator(target);
  const transfer = await node.evaluateHandle((_, { name, data }) => {
    const files = new DataTransfer();
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    files.items.add(new File([bytes], name, { type: 'application/octet-stream' }));
    return files;
  }, { name: file.name, data: file.buffer.toString('base64') });
  await node.dispatchEvent('dragover', { dataTransfer: transfer });
  await expect(list ? page.locator('.notes-drop') : editor(page).locator('#map-drop')).toBeVisible();
  if (capture) await screenshot(page, capture);
  await node.dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();
}

// Exercise the desktop adapter using Tauri's physical coordinates and one-use path read.
export async function installDesktopDrop(page: Page) {
  await page.evaluate(() => {
    type Command = { event: string; handler: number; eventId: number; request: { paths: string[]; maxBytes: number } };
    const host = Reflect.get(window, '__TAURI_INTERNALS__') as {
      invoke(cmd: string, args: Command, options?: unknown): Promise<unknown>;
      transformCallback(fn: (data: unknown) => void): number;
    };
    const invoke = host.invoke;
    const callbacks = new Map<number, (event: unknown) => void>();
    const events = new Map<number, string>();
    let next = 20;
    host.transformCallback = fn => { callbacks.set(++next, fn); return next; };
    let file: { name: string; data: string } | undefined;
    host.invoke = async (cmd, args, options) => {
      if (cmd === 'plugin:event|listen') { events.set(args.handler, args.event); return args.handler; }
      if (cmd === 'plugin:event|unlisten') { events.delete(args.eventId); return; }
      if (cmd !== 'codex_gui_dropped_files') return invoke(cmd, args, options);
      if (!file || args.request.paths[0] !== 'C:/fixture/' + file.name || !args.request.maxBytes) throw Error();
      const result = { files: [{ ...file, mimeType: 'application/octet-stream' }] };
      file = undefined;
      return result;
    };
    Reflect.set(window, 'dispatchMapDrop', (type: string, name: string, data: string) => {
      const frame = document.querySelector('.mind-map-page')!.getBoundingClientRect();
      const position = { x: (frame.x + 20) * devicePixelRatio, y: (frame.y + 20) * devicePixelRatio };
      file = { name, data };
      for (const [id, event] of events) {
        if (event !== 'tauri://drag-' + type) continue;
        callbacks.get(id)?.({ payload: { position, paths: ['C:/fixture/' + name] } });
      }
    });
  });
}

export async function desktopDrop(page: Page, file: Archive, capture: string) {
  const emit = (type: string) => page.evaluate(({ type, name, data }) => {
    Reflect.get(window, 'dispatchMapDrop')(type, name, data);
  }, { type, name: file.name, data: file.buffer.toString('base64') });
  await emit('enter');
  await expect(page.locator('.notes-drop')).toBeVisible();
  await screenshot(page, capture);
  await emit('drop');
}
