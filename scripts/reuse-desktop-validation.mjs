import { setTimeout } from 'node:timers/promises';

const WORKFLOW = 'desktop-validation.yml';
const POLL_INTERVAL_MS = 30_000;
const MAX_POLLS = 120;

// Only complete trusted branch frontend checks can replace release frontend
// checks. Native release validation always runs once per host. PR runs may use
// a merge commit or reduced selection and are never release evidence.
export async function reuseDesktopValidation({ github, context, core, sha, wait = setTimeout,
  maxPolls = MAX_POLLS }) {
  for (let poll = 0; poll <= maxPolls; poll += 1) {
    let runs;
    try {
      runs = await github.paginate(github.rest.actions.listWorkflowRuns, {
        ...context.repo, workflow_id: WORKFLOW, head_sha: sha,
        event: 'push', branch: 'master', per_page: 100,
      });
    } catch (error) {
      core.warning(`Cannot look up validation; running checks locally: ${error.message}`);
      return false;
    }
    const candidates = runs.filter(run => run.id !== context.runId && run.head_sha === sha
      && run.event === 'push' && run.head_branch === 'master'
      && run.repository?.full_name === `${context.repo.owner}/${context.repo.repo}`);
    const latest = candidates.sort((left, right) => right.id - left.id)[0];
    if (latest?.status === 'completed' && latest.conclusion === 'success') {
      core.info(`Reusing desktop frontend validation for ${sha}: ${latest.html_url}`);
      await core.summary.addLink('Reused desktop frontend validation', latest.html_url).write();
      return true;
    }
    if (!latest || latest.status === 'completed' || poll === maxPolls) return false;
    core.info(`Waiting for branch validation of ${sha} (${poll + 1}/${maxPolls}).`);
    await wait(POLL_INTERVAL_MS);
  }
  return false;
}
