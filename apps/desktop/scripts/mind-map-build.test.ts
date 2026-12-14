import { createRequire } from 'node:module';
import { build } from 'vite';
import { expect, it } from 'vitest';
import config from './vite.config';
import base from '../src-tauri/tauri.conf.json';
import mac from '../src-tauri/tauri.macos.conf.json';

it('allows the packaged mind map script in sandboxed macOS frames without exposing other assets', async () => {
  const { resolve } = createRequire(import.meta.url);
  const result = await build({
    configFile: false, publicDir: false, logLevel: 'silent',
    build: { write: false, rollupOptions: {
      input: [
        resolve('@remoteai/mind-elixir/runtime.js') + '?url',
        resolve('@remoteai/mind-elixir/browser.js') + '?url',
      ],
      preserveEntrySignatures: 'strict', output: config.build?.rollupOptions?.output,
    } },
  });
  const [bundle] = Array.isArray(result) ? result : [result];
  if (!('output' in bundle)) throw new Error('Expected a production build');
  const assets = bundle.output.filter(file => file.type === 'asset').map(file => file.fileName);
  const [script] = assets.filter(name => name.startsWith('assets/mind-map/'));
  expect(script).toMatch(/^assets\/mind-map\/runtime-[\w-]+\.js$/);
  expect(assets).toContainEqual(expect.stringMatching(/^assets\/browser-[\w-]+\.js$/));

  // WebKit does not match the inherited 'self' for the opaque origin of an allow-scripts srcdoc.
  const directory = new URL('.', 'tauri://localhost/' + script).href;
  expect(mac.app.security.csp['script-src'].split(/\s+/).sort()).toEqual([
    ...base.app.security.csp['script-src'].split(/\s+/), directory,
  ].sort());
});
