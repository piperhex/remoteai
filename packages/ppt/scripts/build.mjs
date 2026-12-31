import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import less from 'less';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const { dependencies, version } = require('../package.json');
const entries = { preview: 'src/preview.ts', editor: 'src/editor.ts' };

// Keep the pinned dependency immutable. An upstream writer change requires a fresh review.
async function legacyWriter({ path }) {
  const source = await readFile(path, 'utf8');
  const original = 'slide.shapes.map((shape) => shapeXml(shape, ctx)).join("")';
  if (source.split(original).length !== 2) throw new Error('Unexpected legacy slide writer');
  const render = 'legacySlideXml(slide.shapes, shape => shapeXml(shape, ctx), esc)';
  return { contents: "import { legacySlideXml } from 'remoteai:legacy-slide';\n" + source.replace(original, render) };
}

// In 4.25.0 a stage redraw replaces the open sheet, blurring fields on every keystroke
// and dropping comment drafts when a phone keyboard resizes the viewport. The inspector
// already updates its own fields in place. Only redraw the other sheets when their data changes.
async function viewerControls({ path }) {
  const source = await readFile(path, 'utf8');
  const update = 'update(V,B,H){y=V,S=B,v=H,b&&D(b),z();}';
  const print = 'showPrint:b!==void 0,disabled:b===void 0,translate:t';
  const layer = 'x.textContent=Qv(a),c.append(m,x)';
  if ([update, print, layer].some(marker => source.split(marker).length !== 2)) {
    throw new Error('Review the pinned PPT viewer sheet, layer and notes bindings');
  }
  const refresh = `update(page,slides,comments){
    const changed = page !== y || slides !== S;
    y=page; S=slides; v=comments;
    if (changed && b && b !== "inspector") D(b);
    z();
  }`;
  // Keep slide text as the label. Fall back to localised object types instead of exposing raw types and XML paths.
  const label = 'x.textContent=formatSelectionPaneLabel(selectionPaneLabel({...a,name:""},d),t),'
    + 'c.title=x.textContent,c.append(m,x)';
  // The generic notes toolbar otherwise offers Print even with the sandbox's print capability off.
  return { contents: source.replace(update, refresh).replace(layer, label)
    .replace(print, 'showPrint:false,disabled:b===void 0,translate:t') };
}

// The UI and the vanilla binding must share the engine, even when npm nests a copy under each.
function presentationAssets() {
  return {
    name: 'presentation-assets',
    setup(builder) {
      builder.onResolve({ filter: /^remoteai:legacy-slide$/ }, () => ({ path: resolve(root, 'src/legacySlide.mjs') }));
      builder.onLoad({ filter: /[\\/]ooxml-core[\\/]dist[\\/]package-writer-[\w-]+\.mjs$/ }, legacyWriter);
      builder.onLoad({ filter: /[\\/]pptx-vanilla-viewer[\\/]dist[\\/]index\.js$/ }, viewerControls);
      builder.onResolve({ filter: /^ooxml-(core|ui)\// }, args => {
        if (args.pluginData?.deduped) return;
        return builder.resolve(args.path, {
          kind: args.kind, resolveDir: root, pluginData: { deduped: true },
        });
      });
      builder.onLoad({ filter: /(?:editor|compactControls)\.less$/ }, async ({ path }) => {
        const style = await less.render(await readFile(path, 'utf8'), { filename: path, javascriptEnabled: false });
        // Less preserves the checkout's line endings in inline imports. Normalize before JS string escaping.
        return { loader: 'text', contents: style.css.replaceAll('\r\n', '\n') };
      });
    },
  };
}

async function notices(inputs) {
  const packages = new Map();
  for (const input of Object.keys(inputs)) {
    const match = input.match(/^(.*node_modules\/)((?:@[^/]+\/)?[^/]+)\//);
    if (!match) continue;
    const folder = resolve(root, match[1], match[2]);
    if (packages.has(folder)) continue;
    const { name, version } = JSON.parse(await readFile(resolve(folder, 'package.json'), 'utf8'));
    packages.set(folder, name + '@' + version);
  }
  // The renderer ships a prebundled browser module, so its embedded libraries are absent from the metafile.
  if ([...packages.values()].some(name => name.startsWith('@aiden0z/pptx-renderer@'))) {
    const preview = createRequire(require.resolve('@aiden0z/pptx-renderer/browser'));
    for (const id of ['jszip', 'echarts', 'zrender']) {
      const source = id === 'zrender' ? createRequire(preview.resolve('echarts')) : preview;
      const file = source.resolve(id + '/package.json');
      packages.set(dirname(file), id + '@' + source(file).version);
    }
  }
  const result = new Map();
  for (const [folder, name] of packages) {
    const pattern = /^(license|notice|third-party-licenses)(\.(txt|md|markdown))?$/i;
    const files = (await readdir(folder)).filter(file => pattern.test(file));
    if (name.startsWith('@aiden0z/pptx-renderer@')) {
      files.push('THIRD_PARTY_NOTICES.md', 'licenses/ECMA-text-copyright-notice.txt',
        'licenses/mtx-decompressor-MPL-2.0.txt');
    }
    for (const file of files) {
      const text = await readFile(resolve(folder, file), 'utf8');
      const key = name + '/' + file;
      result.set(key, '/*! ' + key + '\n' + text.trim().replaceAll('*/', '* /') + '\n*/');
    }
  }
  return [...result.keys()].sort().map(key => result.get(key)).join('\n');
}

/** Build one offline script for sandboxed frames and Native WebViews. */
export async function buildScript(kind) {
  if (!Object.hasOwn(entries, kind)) throw new Error('Unknown presentation asset');
  const result = await build({
    absWorkingDir: root, entryPoints: [entries[kind]], bundle: true, write: false, format: 'iife', metafile: true,
    minify: true, legalComments: 'inline', target: ['chrome100', 'safari16'],
    // Preserve significant whitespace inside Lit templates in tracked text snapshots.
    supported: { 'template-literal': false },
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [presentationAssets()],
  });
  if (result.outputFiles.length !== 1) throw new Error('PPT must be self-contained');
  if (kind === 'editor' && !result.metafile.inputs['src/legacySlide.mjs']) {
    throw new Error('Missing legacy slide writer integration');
  }
  if (kind === 'editor' && !Object.keys(result.metafile.inputs).some(file =>
    file.endsWith('pptx-vanilla-viewer/dist/index.js'))) {
    throw new Error('Missing presentation controls integration');
  }
  // esbuild also retains license comments inside the bundle. Normalize both sets of notices for Git.
  const licenses = await notices(result.metafile.inputs);
  const source = result.outputFiles[0].text + '\n' + licenses + '\n';
  return source.replaceAll('\r\n', '\n').replace(/[ \t]+$/gm, '');
}

async function writeScripts(destination, extension, record) {
  await mkdir(destination, { recursive: true });
  for (const kind of Object.keys(entries)) {
    const source = await buildScript(kind);
    const name = kind + extension;
    await writeFile(resolve(destination, name), source);
    if (record) record['packages/ppt/' + name] = createHash('sha256').update(source).digest('hex');
  }
}

export async function exportPpt(vendor, files) {
  await writeScripts(resolve(vendor, 'packages/ppt'), '.txt', files);
  return { version, dependencies };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeScripts(resolve(root, 'dist'), '.js');
}
