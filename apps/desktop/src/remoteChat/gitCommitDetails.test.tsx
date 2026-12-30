// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommitDetails } from '../../../../shared/git/timeline/CommitDetails';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import { useRemoteGit } from '../../../../shared/remote-chat/useRemoteGit';
import type { TimelineClient, TimelineResponse } from '../../../../shared/remote-chat/gitExtras/timeline';
import type { GitCommit } from '../../../../shared/remote-chat/gitTypes';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const timeline = vi.fn<TimelineClient>();
let client: ReturnType<typeof createAsyncGitFixture>;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let commits: GitCommit[];

function Fixture({ commit, connected = true }: { commit: GitCommit; connected?: boolean }) {
  const panel = useRemoteGit({ client, cwd: '/project', active: true, connected });
  return panel.repository && <CommitDetails panel={panel} commit={commit} />;
}

const render = (commit: GitCommit, connected = true) => act(async () =>
  root.render(<StrictMode><Fixture commit={commit} connected={connected} /></StrictMode>));
const reply = (commit: GitCommit, message: string): TimelineResponse =>
  ({ kind: 'details', details: { commit, message, branches: ['main'] } });

beforeEach(async () => {
  timeline.mockReset();
  client = createAsyncGitFixture();
  client.timeline = timeline;
  const repository = client.repository;
  client.repository = async cwd => ({ ...await repository(cwd), syncVersion: 1 });
  commits = (await client.history('/project', 0)).commits;
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(async () => { await act(async () => root.unmount()); });

it('keeps the selected repository and message when a previous read finishes late', async () => {
  let finish!: (data: TimelineResponse) => void;
  timeline.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(reply(commits[1], 'First line\r\nsecond line\r\n\r\n  indented\r\n'));
  await render(commits[0]);
  expect(container.textContent).toContain(commits[0].subject);
  await render({ ...commits[1], repository: '/project/nested' });
  expect(timeline).toHaveBeenLastCalledWith('/project/nested', { action: 'details', commit: commits[1].hash });
  await act(async () => finish(reply(commits[0], 'old message')));
  expect(container.querySelector('strong')?.textContent).toBe('First line');
  expect(container.querySelector('.gt-message')?.textContent).toBe('second line\n\n  indented');
  expect(container.textContent).not.toContain('old message');
  expect(timeline).toHaveBeenCalledTimes(2);
});

it('keeps the selected summary on error, retries in place and skips reads when offline', async () => {
  timeline.mockRejectedValueOnce(new Error('failed to read')).mockResolvedValueOnce(reply(commits[0], 'Updated'));
  await render(commits[0]);
  expect(container.textContent).toContain(commits[0].subject);
  const retry = container.querySelector<HTMLButtonElement>('[role=alert] button');
  expect(retry).toBeTruthy();
  await act(async () => retry!.click());
  expect(container.textContent).toContain('Updated');
  expect(container.querySelector('[role=alert]')).toBeNull();
  await render(commits[1], false);
  expect(container.textContent).toContain(commits[1].subject);
  expect(container.textContent).not.toContain('Updated');
  expect(timeline).toHaveBeenCalledTimes(2);
});

it('shows the summary without requesting details from older hosts', async () => {
  client.repository = createAsyncGitFixture().repository;
  await render(commits[0]);
  expect(container.textContent).toContain(commits[0].subject);
  expect(container.textContent).toContain(commits[0].author);
  expect(container.querySelector('.gt-compare')).toBeNull();
  expect(timeline).not.toHaveBeenCalled();
});
