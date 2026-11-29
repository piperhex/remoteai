import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRecorded } from './testing/run-recorded.mjs';
import { browserRetryPlan, browserRetryPassed } from './testing/playwright-timeouts.mjs';

const reporter = fileURLToPath(new URL('./testing/playwright-evidence.mjs', import.meta.url));
const defaultRoot = fileURLToPath(new URL('../.codex-tmp/ci-tests/playwright/', import.meta.url));
const read = path => JSON.parse(readFileSync(path, 'utf8'));

async function attempt({ cli, args, directory, selection }) {
  mkdirSync(directory, { recursive: true });
  const flags = ['--retries=0', '--trace=retain-on-failure', `--add-reporter=${reporter}`,
    `--output=${join(directory, 'artifacts')}`];
  if (selection) flags.push('--last-failed', '--no-deps', `--last-failed-file=${selection}`);
  else flags.push(`--last-failed-file=${join(directory, 'last-run.json')}`);
  const execution = await runRecorded({ command: process.execPath, args: [cli, 'test', ...args, ...flags],
    log: join(directory, 'console.log'), env: { ...process.env, PW_CI_ATTEMPT_DIR: directory } });
  if (execution.signal) return { ...execution, report: null };
  // A missing or malformed report must fail closed, never turn a broken run green.
  return { ...execution, report: read(join(directory, 'results.json')) };
}

async function runCi(cli, args) {
  const root = resolve(process.env.TEST_DIAGNOSTICS_DIR || defaultRoot);
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'run-'));
  console.log(`Browser attempt records: ${directory}`);
  const first = await attempt({ cli, args, directory: join(directory, 'first') });
  if (!first.report || first.code === 0 || first.report.status !== 'failed') return first.code;
  const { timedOut, permanentFailure } = browserRetryPlan(first.report);
  if (!timedOut.length) return first.code;
  const selection = join(directory, 'timeout-selection.json');
  writeFileSync(selection, JSON.stringify({ status: 'failed', failedTests: timedOut.map(test => test.id) }));
  console.log(`Retrying ${timedOut.length} timed-out browser test(s) once; first attempt is retained.`);
  const retry = await attempt({ cli, args, directory: join(directory, 'retry'), selection });
  const recovered = retry.code === 0 && retry.report && browserRetryPassed(retry.report, timedOut);
  const summary = { timedOut: timedOut.map(test => test.name), recovered: Boolean(recovered), permanentFailure };
  writeFileSync(join(directory, 'retry-summary.json'), JSON.stringify(summary, null, 2));
  const message = `${recovered ? 'FLAKY: timeout retry passed' : 'Timeout retry failed'} (${timedOut.length} tests).`;
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${message}\n`);
  return recovered && !permanentFailure ? 0 : 1;
}

async function main() {
  const require = createRequire(resolve('package.json'));
  const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
  const args = process.argv.slice(2);
  if (!process.env.CI || args.some(arg => ['--list', '--help', '--ui', '--debug'].includes(arg))) {
    const result = spawnSync(process.execPath, [cli, 'test', ...args], { stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 1;
  }
  return runCi(cli, args);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(error); process.exitCode = 1; });
}
