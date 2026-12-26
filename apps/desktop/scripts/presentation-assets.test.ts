import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { officeAssetsPlugin } from '../../../shared/file-preview/office/officeAssetsPlugin';

it('reuses the development PPT script between documents and reloads it after a source change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remoteai-presentation-'));
  const editor = join(root, 'editor.txt');
  await writeFile(editor, 'editor one');
  await writeFile(join(root, 'preview.txt'), 'preview');
  const server = await createServer({
    root, configFile: false, logLevel: 'silent', publicDir: false, optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, watch: null },
    plugins: [officeAssetsPlugin(pathToFileURL(root + sep))],
  });
  try {
    await server.listen();
    const origin = server.resolvedUrls!.local[0];
    const request = async (kind: string) => (await fetch(origin + 'office-preview/' + kind + '.js')).text();
    for (const kind of ['preview', 'editor']) {
      await server.environments.client.pluginContainer.load('\0virtual:ppt/' + kind + '?office-script');
    }
    expect(await request('presentation')).toBe('editor one');
    await writeFile(editor, 'editor two');
    expect(await request('presentation')).toBe('editor one');
    expect(await request('pptx')).toBe('preview');
    server.watcher.emit('all', 'change', editor);
    expect(await request('presentation')).toBe('editor two');
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
