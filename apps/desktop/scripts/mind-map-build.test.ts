import { createRequire } from 'node:module';
import { build } from 'vite';
import { expect, it, vi } from 'vitest';
import { boardsPlugin } from '../../../shared/boards/boardsPlugin';
import { officeAssetsPlugin } from '../../../shared/file-preview/office/officeAssetsPlugin';
import { notesPlugin } from '../../../shared/notes/notesPlugin';
import { workbookPlugin } from '../../../shared/workbooks/workbookPlugin';
import config from './vite.config';
import base from '../src-tauri/tauri.conf.json';
import mac from '../src-tauri/tauri.macos.conf.json';

it('limits macOS sandbox exceptions to packaged editor scripts', async ({ onTestFinished }) => {
  // On Node 20 the locale fixture supplies only navigator.language, but Sass expects a user agent.
  if (globalThis.navigator && !navigator.userAgent) {
    vi.stubGlobal('navigator', { language: navigator.language, userAgent: 'Node.js' });
    onTestFinished(() => { vi.unstubAllGlobals(); });
  }
  const { resolve } = createRequire(import.meta.url);
  const result = await build({
    configFile: false, publicDir: false, logLevel: 'silent',
    plugins: [
      boardsPlugin(new URL('../../../packages/excalidraw/', import.meta.url)),
      notesPlugin(), officeAssetsPlugin(new URL('../../../packages/ppt/', import.meta.url)),
      workbookPlugin(new URL('../../../packages/xlsx-viewer/', import.meta.url)),
    ],
    build: { write: false, rollupOptions: {
      input: [
        resolve('@remoteai/mind-elixir/runtime.js') + '?url',
        resolve('@remoteai/mind-elixir/browser.js') + '?url',
        resolve('../../../shared/file-preview/office/browserScript.ts'),
      ],
      preserveEntrySignatures: 'strict', output: config.build?.rollupOptions?.output,
    } },
  });
  const [bundle] = Array.isArray(result) ? result : [result];
  if (!('output' in bundle)) throw new Error('Expected a production build');
  const assets = bundle.output.filter(file => file.type === 'asset').map(file => file.fileName);
  const scripts = assets.filter(name => /^assets\/(boards|mind-map|notes|office|workbooks)\//.test(name)).sort();
  expect(scripts).toEqual([
    expect.stringMatching(/^assets\/boards\/editor-[0-9a-f]{16}\.js$/),
    expect.stringMatching(/^assets\/mind-map\/runtime-[\w-]+\.js$/),
    expect.stringMatching(/^assets\/notes\/editor-[0-9a-f]{16}\.js$/),
    expect.stringMatching(/^assets\/office\/office-docx-[\w-]+\.js$/),
    expect.stringMatching(/^assets\/office\/office-pptx-[\w-]+\.js$/),
    expect.stringMatching(/^assets\/office\/office-presentation-[\w-]+\.js$/),
    expect.stringMatching(/^assets\/workbooks\/editor-[0-9a-f]{16}\.js$/),
  ]);
  expect(assets).toContainEqual(expect.stringMatching(/^assets\/browser-[\w-]+\.js$/));

  // WebKit does not match the inherited 'self' for the opaque origin of an allow-scripts srcdoc.
  const directories = new Set(scripts.map(script => new URL('.', 'tauri://localhost/' + script).href));
  expect(mac.app.security.csp['script-src'].split(/\s+/).sort()).toEqual([
    ...base.app.security.csp['script-src'].split(/\s+/), ...directories,
  ].sort());
}, 30_000);
