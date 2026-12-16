import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const { revision, repository, versions } = JSON.parse(fs.readFileSync(path.join(root, 'upstream.json'), 'utf8'));
if (!process.argv[2] || !process.argv[3]) throw new Error('Supply the upstream checkout and a new destination.');
const target = path.resolve(process.argv[3]);
if (fs.existsSync(target)) throw new Error('Use a new directory to avoid mixing different revisions.');
const source = fs.realpathSync(process.argv[2]);
const git = (...args) => execFileSync('git', args, {
  cwd: source, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
}).trim();
if (git('rev-parse', 'HEAD') !== revision || git('status', '--porcelain')) {
  throw new Error(`Provide a clean checkout of ${repository} at ${revision}`);
}

const packages = ['src/core', 'src/ui', ...git('ls-files', 'viewers/xlsx/packages/*/package.json')
  .split('\n').map(file => path.posix.dirname(file))];
const files = new Set(['LICENSE', 'NOTICE', 'PROVENANCE.md', 'src/ui/src/raw.d.ts']);
const relative = file => path.relative(source, file).split(path.sep).join('/');
const config = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
const paths = Object.fromEntries(Object.entries(config.compilerOptions.paths)
  .map(([name, entries]) => [name, entries.map(entry => entry.replace('./upstream/', './'))]));

// Follow type-only imports as well as the runtime graph. The upstream monorepo includes several
// unrelated products, so root this traversal at the complete Excel engine, UI and public binding.
const roots = ['src/core/xlsx', 'src/ui/src/xlsx', 'viewers/xlsx/packages/react/src',
  'viewers/xlsx/packages/core/src', 'viewers/xlsx/packages/web-component/src'];
const tracked = new Set(git('ls-files', '-z', 'src', 'viewers/xlsx').split('\0'));
const rootNames = [...tracked].filter(file => roots.some(dir => file.startsWith(dir + '/'))
  && !/(__fixtures__|test-support|\.test\.)/.test(file) && /\.tsx?$/.test(file));
const options = ts.convertCompilerOptionsFromJson({
  ...config.compilerOptions, baseUrl: source, paths, types: [],
}, source).options;
const program = ts.createProgram(rootNames.map(file => path.join(source, file)), options);
for (const file of program.getSourceFiles()) {
  const name = relative(file.fileName);
  if (!tracked.has(name)) continue;
  files.add(name);
  for (const match of file.text.matchAll(/['"]([.][^'"\n]+)\?raw['"]/g)) {
    const asset = relative(path.resolve(path.dirname(file.fileName), match[1]));
    if (tracked.has(asset)) files.add(asset);
  }
}

for (const directory of packages) {
  const { name, version } = JSON.parse(fs.readFileSync(path.join(source, directory, 'package.json'), 'utf8'));
  if (versions[name] !== version) throw new Error('Unexpected upstream version for ' + name + ': ' + version);
}
for (const file of tracked) {
  if (file.startsWith('viewers/xlsx/packages/') && file.includes('/src/') && !/(\/test-|\.test\.)/.test(file)) {
    files.add(file);
  }
}
for (const directory of [...packages, 'viewers/xlsx']) {
  for (const name of ['LICENSE', 'NOTICE', 'THIRD-PARTY-LICENSES']) {
    if (tracked.has(directory + '/' + name)) files.add(directory + '/' + name);
  }
}

for (const file of [...files].sort()) {
  const data = fs.readFileSync(path.join(source, file), 'utf8').replaceAll('\r\n', '\n');
  const destination = path.join(target, file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, data);
}
execFileSync(process.execPath, [path.join(root, 'scripts/verify-upstream.mjs'), source, '--check-dir', target],
  { stdio: 'inherit' });
