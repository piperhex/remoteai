import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
const nodeTests = [
  'src/pages/codexConfig/schema.test.mjs',
  'scripts/cli-gui-acp-process.test.mjs',
  'scripts/browser-extension-popup-context.test.mjs',
];

export function behaviorTestArguments(changes) {
  const args = ['run', '--config', 'scripts/vitest.config.ts',
    ...nodeTests.flatMap(file => ['--exclude', file])];
  // Deleted files, dependency updates, config and shared gitlinks require the full
  // suite: an import graph alone cannot establish their affected behavior.
  const sourceOnly = changes.length > 0 && changes.every(({ status, file }) =>
    ['A', 'M'].includes(status) && /^apps\/desktop\/src\/.*\.[cm]?[jt]sx?$/.test(file));
  if (!sourceOnly) return args;
  return ['related', '--run', ...args.slice(1), '--passWithNoTests',
    ...changes.map(({ file }) => file.slice('apps/desktop/'.length))];
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: desktop, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function main() {
  const base = process.env.TEST_BASE;
  let changes = [];
  if (base) {
    if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('TEST_BASE must be a full commit SHA');
    const diff = execFileSync('git', ['diff', '--name-status', '--no-renames', '-z', `${base}...HEAD`],
      { encoding: 'utf8', cwd: desktop }).split('\0');
    for (let i = 0; i + 1 < diff.length; i += 2) changes.push({ status: diff[i], file: diff[i + 1] });
  }
  const args = behaviorTestArguments(changes);
  console.log(`Desktop behavior selection: ${args[0] === 'related' ? 'related PR tests' : 'full suite'}`);
  run(process.execPath, [fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)), ...args]);
  run(process.execPath, ['--test', ...nodeTests]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
