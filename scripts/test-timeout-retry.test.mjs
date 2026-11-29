import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { browserRetryPlan, browserRetryPassed, isBrowserTimeout } from './testing/playwright-timeouts.mjs';

const root = resolve('.codex-tmp/ci-tests/timeout-retry-verification');
mkdirSync(root, { recursive: true });
const fixture = 'scripts/testing/fixtures/timeout-retry';
const read = path => JSON.parse(readFileSync(path, 'utf8'));

function runFixture(framework, selection, ci = true) {
  const directory = mkdtempSync(join(root, `${framework}-`));
  const state = join(directory, 'state');
  mkdirSync(state);
  const reports = join(directory, 'reports');
  const args = framework === 'vitest'
    ? ['node_modules/vitest/vitest.mjs', 'run', '--config', `${fixture}/vitest.config.mts`, '-t', selection]
    : ['scripts/test-playwright.mjs', '--config', `${fixture}/playwright.config.mts`, '--grep', selection.replace(/^\^/, '')];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, CI: ci ? 'true' : '', GITHUB_STEP_SUMMARY: '',
      RETRY_FIXTURE_STATE: state, TEST_DIAGNOSTICS_DIR: reports } });
  writeFileSync(join(directory, 'verification.log'), `${result.stdout}\n${result.stderr}`);
  assert.ifError(result.error);
  const count = name => readFileSync(join(state, name), 'utf8').trim().split('\n').length;
  return { result, reports, count };
}

for (const framework of ['vitest', 'playwright']) {
  test(`${framework}: retry only a timeout once, retain its first error, and do not rerun passes`, () => {
    const { result, reports, count } = runFixture(framework, '^(timeout_once|passes)$');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(count('timeout_once'), 2);
    assert.equal(count('passes'), 1);
    if (framework === 'vitest') {
      const events = readdirSync(reports).flatMap(name => readFileSync(join(reports, name), 'utf8')
        .trim().split('\n').map(JSON.parse));
      assert.equal(events[0].attempt, 1);
      assert.match(events[0].errors[0].message, /^Test timed out/);
      assert.ok(events[0].errors[0].stack);
      assert.equal(events[1].attempt, 2);
      assert.equal(events[1].state, 'pass');
    } else {
      const run = join(reports, readdirSync(reports)[0]);
      assert.match(readFileSync(join(run, 'first/console.log'), 'utf8'), /first timeout diagnostic/);
      assert.equal(read(join(run, 'first/results.json')).cases.find(test => test.status === 'timedOut').errors.length, 1);
      assert.equal(read(join(run, 'retry-summary.json')).recovered, true);
    }
  });

  test(`${framework}: persistent timeouts stop after two attempts; assertions are never retried`, () => {
    const { result, count } = runFixture(framework, '^(persistent_timeout|assertion_failure|passes)$');
    assert.notEqual(result.status, 0);
    assert.equal(count('persistent_timeout'), 2);
    assert.equal(count('assertion_failure'), 1);
    assert.equal(count('passes'), 1);
  });

  test(`${framework}: a recovered timeout cannot hide an independent assertion failure`, () => {
    const { result, count } = runFixture(framework, '^(timeout_once|assertion_failure)$');
    assert.notEqual(result.status, 0);
    assert.equal(count('timeout_once'), 2);
    assert.equal(count('assertion_failure'), 1);
  });

  test(`${framework}: local runs keep zero retries`, () => {
    const { result, count } = runFixture(framework, '^timeout_once$', false);
    assert.notEqual(result.status, 0);
    assert.equal(count('timeout_once'), 1);
  });
}

test('browser selection distinguishes action timeouts, assertion failures and incomplete runs', () => {
  const action = { id: 'one', expectedStatus: 'passed', status: 'failed',
    errors: [{ message: 'TimeoutError: locator.click: Timeout 200ms exceeded.' }] };
  assert.equal(isBrowserTimeout(action), true);
  assert.equal(isBrowserTimeout({ ...action, errors: [{ message: 'expected timeout to equal success' }] }), false);
  assert.equal(isBrowserTimeout({ ...action, expectedStatus: 'failed' }), false);
  const plan = browserRetryPlan({ errors: [], cases: [action, { ...action, id: 'two', status: 'notRun' }] });
  assert.equal(plan.timedOut.length, 1);
  assert.equal(plan.permanentFailure, true);
  assert.equal(browserRetryPassed({ status: 'passed', errors: [], cases: [] }, [action]), false);
});

test('browser retains initial traces and screenshots after an action-timeout recovery', {
  skip: !process.env.TIMEOUT_RETRY_BROWSER_TESTS,
}, () => {
  const { result, reports, count } = runFixture('playwright', '^browser_timeout$');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(count('browser_timeout'), 2);
  const run = join(reports, readdirSync(reports)[0]);
  const first = read(join(run, 'first/results.json')).cases.find(test => test.id);
  assert.ok(first.attachments.some(item => item.name === 'trace' && readFileSync(item.path).length > 0));
  assert.ok(first.attachments.some(item => item.name === 'screenshot' && readFileSync(item.path).length > 0));
});
