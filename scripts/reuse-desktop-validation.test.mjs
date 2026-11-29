import assert from 'node:assert/strict';
import test from 'node:test';
import { reuseDesktopValidation } from './reuse-desktop-validation.mjs';

const sha = 'a'.repeat(40);
const success = { id: 1, head_sha: sha, event: 'push', head_branch: 'master',
  repository: { full_name: 'owner/repo' }, status: 'completed', conclusion: 'success',
  html_url: 'https://github.com/owner/repo/actions/runs/1' };

function fixture(responses) {
  const requests = [];
  const waits = [];
  const links = [];
  const core = { info() {}, warning() {}, summary: {
    addLink(...link) { links.push(link); return this; }, async write() {},
  } };
  const github = { rest: { actions: { listWorkflowRuns() {} } }, async paginate(method, args) {
    assert.equal(method, github.rest.actions.listWorkflowRuns);
    requests.push(args);
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  } };
  return { requests, waits, links, run: () => reuseDesktopValidation({ github, core, sha,
    context: { repo: { owner: 'owner', repo: 'repo' }, runId: 99 },
    wait: async ms => { waits.push(ms); }, maxPolls: 2 }) };
}

test('reuses a successful complete branch run for exactly the checked-out SHA', async () => {
  const check = fixture([[success]]);
  assert.equal(await check.run(), true);
  assert.deepEqual(check.requests[0], { owner: 'owner', repo: 'repo', workflow_id: 'desktop-validation.yml',
    head_sha: sha, event: 'push', branch: 'master', per_page: 100 });
  assert.equal(check.links[0][1], success.html_url);
});

for (const change of [
  { head_sha: 'b'.repeat(40) }, { event: 'pull_request' }, { head_branch: 'feature' },
  { id: 99 }, { repository: { full_name: 'fork/repo' } },
  { conclusion: 'failure' }, { conclusion: 'cancelled' }, { conclusion: 'skipped' },
]) {
  test(`does not reuse incompatible evidence ${JSON.stringify(change)}`, async () => {
    assert.equal(await fixture([[{ ...success, ...change }]]).run(), false);
  });
}

test('waits for the same SHA instead of starting a concurrent duplicate', async () => {
  const check = fixture([[{ ...success, status: 'in_progress', conclusion: null }], [success]]);
  assert.equal(await check.run(), true);
  assert.deepEqual(check.waits, [30_000]);
});

test('an older success cannot hide a newer failing run for the same commit', async () => {
  const check = fixture([[success, { ...success, id: 2, conclusion: 'failure' }]]);
  assert.equal(await check.run(), false);
  assert.deepEqual(check.links, []);
});

test('a failed, missing, unavailable or timed-out run falls back to real checks', async () => {
  for (const responses of [[], [new Error('API unavailable')],
    [[{ ...success, status: 'in_progress' }], [{ ...success, conclusion: 'failure' }]],
    Array.from({ length: 3 }, () => [{ ...success, status: 'queued', conclusion: null }])]) {
    const check = fixture(responses.length ? responses : [[]]);
    assert.equal(await check.run(), false);
    assert.ok(check.waits.length <= 2);
  }
});
