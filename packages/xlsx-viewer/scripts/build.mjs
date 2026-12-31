import { build } from 'esbuild';
import less from 'less';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { editorAdaptations } from './editor-adaptations.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
const record = JSON.parse(read('upstream.json'));
const notices = ['LICENSE', 'NOTICE', 'src/ui/NOTICE', 'viewers/xlsx/NOTICE', 'src/core/THIRD-PARTY-LICENSES']
  .map(file => read('upstream/' + file)).join('\n');

/** One classic script for an opaque iframe or an offline native WebView, including lazy imports. */
export async function buildEditor() {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['src/editor.tsx'],
    tsconfig: 'tsconfig.json',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: ['chrome105', 'safari16'],
    // Emit escaped whitespace in literals. Some XML and Lit patterns contain a significant tab
    // immediately before a newline, which must survive the exported text assets unchanged.
    supported: { 'template-literal': false },
    define: {
      'process.env.NODE_ENV': '"production"',
      // No external worker URL in this isolated document. Use the upstream in-page fallback.
      'import.meta.url': 'undefined',
    },
    loader: { '.css': 'text' },
    plugins: [editorAdaptations, {
      name: 'workbook-scrollbars',
      setup(builder) {
        builder.onLoad({ filter: /scrollbars\.less$/ }, async ({ path: filename }) => {
          const result = await less.render(fs.readFileSync(filename, 'utf8'), { filename });
          return { contents: result.css, loader: 'text' };
        });
      },
    }],
    minify: true,
    charset: 'utf8',
    legalComments: 'inline',
    banner: { js: `/*! ${record.repository} @ ${record.revision}\n${notices.replaceAll('*/', '* /')} */` },
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(result.metafile.inputs);
  if (!inputs.includes('src/insertFunction.ts')) throw new Error('Missing local function dialog integration');
  if (!inputs.includes('src/rowResize.ts')) throw new Error('Missing spreadsheet row resize integration');
  for (const area of ['src/core/xlsx/formula/', 'src/core/xlsx/read/', 'src/core/xlsx/write/',
    'src/ui/src/xlsx/', 'viewers/xlsx/packages/react/', 'viewers/xlsx/packages/bindings/']) {
    if (!inputs.some(file => file.startsWith('upstream/' + area))) throw new Error('Missing local source ' + area);
  }
  if (inputs.some(file => /node_modules\/(?:ooxml-(?:core|ui)|@christophervr\/xlsx-)/.test(file))) {
    throw new Error('Resolved a registry editor instead of local source');
  }
  return result.outputFiles[0].text;
}

export async function exportEditor(vendor, files) {
  const relative = 'packages/xlsx-viewer/editor.txt';
  const source = await buildEditor();
  const destination = path.join(vendor, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, source);
  files[relative] = createHash('sha256').update(source).digest('hex');
  return record;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const source = await buildEditor();
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist/editor.js'), source);
  console.log(`Built local workbook editor (${Buffer.byteLength(source)} bytes)`);
}
