import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { expect, it } from 'vitest';
import { imageEditorPlugin } from '../../../shared/chat/imageEditorPlugin';

it('embeds the content-hashed editor URL for hosts that cache scripts across upgrades', async () => {
  const entry = fileURLToPath(new URL('../../../shared/chat/imageEditorAsset.ts', import.meta.url));
  const result = await build({
    configFile: false, publicDir: false, logLevel: 'silent', plugins: [imageEditorPlugin()],
    build: { write: false, lib: { entry, formats: ['es'], fileName: 'client' } },
  });
  const [bundle] = Array.isArray(result) ? result : [result];
  if (!('output' in bundle)) throw new Error('Expected a production build');
  const script = bundle.output.find(file => file.type === 'asset' && file.fileName.endsWith('.js'));
  if (!script || script.type !== 'asset') throw new Error('Missing editor script');
  const digest = createHash('sha256').update(script.source).digest('hex').slice(0, 16);
  expect(script.fileName).toBe(`assets/image-editor-${digest}.js`);
  const client = bundle.output.find(file => file.type === 'chunk' && file.isEntry);
  expect(client?.type === 'chunk' && client.code).toContain(script.fileName);
});
