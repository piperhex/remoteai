import type { Page } from '@playwright/test';
import type { DownloadTask } from '../../../shared/downloads/types';

interface Request {
  action: string; request?: Request; operation?: Request; task?: DownloadTask;
  id?: string; offset?: number; data?: string; owner?: string;
}

/** Keep desktop test bytes outside the WebView so reloads must reopen the correct persistent id. */
export async function installMapDownloadHost(page: Page) {
  const files = new Map<string, { task: DownloadTask; bytes: Buffer }>();
  await page.exposeFunction('mapDownloadAction', (input: Request) => {
    const request = input.request ?? input.operation ?? input;
    const { action, id, task, data, offset = 0 } = request;
    const tasks = [...files.values()].map(file => file.task);
    if (action === 'snapshot') return { tasks, activeIds: [], pauseIds: [] };
    if (action === 'list') return tasks;
    if (action === 'pause') return true;
    if (action === 'reset' && task) {
      files.set(task.id, { task, bytes: Buffer.alloc(0) });
      return task;
    }
    if (action === 'remove' && id) return files.delete(id);
    const file = files.get(task?.id ?? id ?? '');
    if (!file) throw Error('Missing managed file');
    if (action === 'write' && data && file.bytes.length === offset) {
      file.bytes = Buffer.concat([file.bytes, Buffer.from(data, 'base64')]);
      return { complete: true, received: file.bytes.length };
    }
    if (action === 'put' && task && file.bytes.length === task.size) {
      file.task = task;
      return task;
    }
    if (action === 'readMapExport' && request.owner === file.task.source.owner) {
      return file.bytes.subarray(offset, offset + 1024 * 1024).toString('base64');
    }
    if (action === 'save') return true;
    if (['icon', 'open', 'reveal'].includes(action)) return null;
    throw Error('Invalid download command ' + action);
  });
  return files;
}

export function invokeMapHost() {
  if (window.top !== window) return;
  Reflect.set(window, 'invokeMapHost', (command: string, args: { request?: Request } | ArrayBuffer,
    options?: { headers: Record<string, string> }) => {
    if (command === 'download_file_action' && !(args instanceof ArrayBuffer)) {
      return Reflect.get(window, 'mapDownloadAction')(args.request);
    }
    if (command === 'download_file_write' && args instanceof ArrayBuffer) {
      const bytes = new Uint8Array(args);
      let data = '';
      for (let i = 0; i < bytes.length; i += 16384) data += String.fromCharCode(...bytes.subarray(i, i + 16384));
      return Reflect.get(window, 'mapDownloadAction')({ action: 'write', id: options?.headers['x-download-id'],
        offset: Number(options?.headers['x-download-offset']), data: btoa(data) });
    }
    return Reflect.get(window, 'mapInvoke')(command, args);
  });
}
