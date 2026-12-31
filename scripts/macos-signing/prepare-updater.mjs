// Install just the locked Tauri signer on the isolated packaging runner, without lifecycle scripts.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const rootLock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));
const name = '@tauri-apps/cli';
const cli = rootLock.packages[`node_modules/${name}`];
const packages = {};
for (const id of [name, ...Object.keys(cli.optionalDependencies)]) {
  const key = `node_modules/${id}`;
  const entry = rootLock.packages[key];
  if (!entry?.integrity || !entry.resolved?.startsWith('https://registry.npmjs.org/')) {
    throw new Error(`Missing pinned Tauri dependency: ${id}`);
  }
  packages[key] = entry;
}
const manifest = { private: true, devDependencies: { [name]: cli.version } };
const lock = { lockfileVersion: rootLock.lockfileVersion, packages: { '': manifest, ...packages } };
const cwd = join(process.env.RUNNER_TEMP, 'updater-cli');
mkdirSync(cwd);
writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest));
writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify(lock));
execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
execFileSync(process.execPath, [join(cwd, 'node_modules', name, 'tauri.js'), 'signer', 'sign', '--help'],
  { stdio: 'ignore' });
