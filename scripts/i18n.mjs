import fs from 'node:fs';
import { withHostManifest } from './i18n-host-manifest.mjs';
import { checkI18nWorkspace } from './i18n-workspace.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const child = path.join(root, 'packages/i18n');
const command = process.argv[2];
if (!['generate', 'check', 'check-host'].includes(command)) {
  throw new Error('Use npm run generate:i18n or npm run check:i18n.');
}
if (!fs.existsSync(path.join(child, 'scripts/cli.mjs'))) {
  throw new Error('Initialize the language package: git submodule update --init packages/i18n');
}
if (command !== 'generate') checkI18nWorkspace(root);
const run = args => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
const cli = (action, ...args) => run([path.join(child, 'scripts/cli.mjs'), action, ...args]);

// Both workspace clients must resolve public exports even when Windows blocks npm's junction.
const metadata = JSON.parse(fs.readFileSync(path.join(child, 'package.json'), 'utf8'));
for (const app of ['desktop', 'website']) {
  const directory = path.join(root, 'apps', app);
  const paths = Object.fromEntries(Object.entries(metadata.exports).map(([entry, target]) => [
    metadata.name + entry.slice(1),
    [path.relative(directory, path.join(child, target)).split(path.sep).join('/')],
  ]));
  const config = path.join(directory, 'tsconfig.i18n.json');
  const contents = JSON.stringify({ compilerOptions: { paths } }, null, 2) + '\n';
  if (command === 'generate') {
    fs.writeFileSync(config, contents);
  } else if (!fs.existsSync(config) || fs.readFileSync(config, 'utf8').replaceAll('\r\n', '\n') !== contents) {
    throw new Error(`${app} language package paths are outdated. Run npm run generate:i18n.`);
  }
}

withHostManifest(root, manifest => {
  if (command === 'generate') {
    cli('generate');
    cli('integrate', '--manifest', manifest, '--root', root);
  } else {
    if (command === 'check') {
      if (!process.env.npm_execpath) throw new Error('Run this check through npm run check:i18n.');
      run([process.env.npm_execpath, 'run', 'check', '--workspace', '@remoteai/i18n']);
    }
    cli('integrate', '--manifest', manifest, '--root', root, '--check');
    cli('scan', '--manifest', manifest, '--root', root);
  }
});
