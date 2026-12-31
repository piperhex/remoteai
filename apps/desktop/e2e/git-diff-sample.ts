import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Use Git's own hunk boundaries and patch offsets, including its whitespace suppression rules. */
export function gitSample(old: string[], next: string[], { finalNewline = true } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'remoteai-diff-'));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args],
    { cwd, env, encoding: 'utf8', windowsHide: true });
  const diff = (...more: string[]) => git('diff', '--full-index', '--no-color', '--no-ext-diff',
    '--no-textconv', '--unified=3', '--diff-algorithm=myers', ...more, '--', 'sample.js');
  const text = next.join('\n') + (finalNewline ? '\n' : '');
  try {
    git('init', '--quiet');
    writeFileSync(join(cwd, 'sample.js'), old.join('\n') + '\n');
    git('add', '--', 'sample.js');
    writeFileSync(join(cwd, 'sample.js'), text);
    return { text, lines: next.length, patch: diff(), ignored: diff('--ignore-all-space', '--ignore-blank-lines') };
  } finally {
    // Only remove the private fixture directory returned by mkdtempSync above.
    rmSync(cwd, { recursive: true, force: true });
  }
}

export function shortLines(count: number) {
  // Stay under the source editor's byte cap even for a 100,000-line document.
  return Array.from({ length: count }, (_, i) => String.fromCharCode(97 + i % 26));
}
