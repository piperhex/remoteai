import type { ChatLink } from '../../../shared/remote-chat/link';
import { object, type RpcRequest } from '../../../shared/remote-chat/protocol';
import { ToolUpdateHost } from '../src/remoteChat/toolUpdates';
import { GIT_WORKFLOW } from '../../../shared/remote-chat/gitExtras/protocol';
import type { StagingRequest } from '../../../shared/remote-chat/gitExtras/staging';
import { createAsyncGitFixture } from '../../../shared/remote-chat/testing/gitFixture';
import { gitReferenceFiles, stagingFixture } from './git-staging-fixture';
import { timelineFixture } from './git-timeline-fixture';
import type { TimelineRequest } from '../../../shared/remote-chat/gitExtras/timeline';

/** Exercise the Web client's real chat transport without modifying a developer's checkout. */
export function installGitHost(editable: boolean) {
  const git = createAsyncGitFixture(gitReferenceFiles());
  const staging = stagingFixture(git);
  const timeline = timelineFixture(git);
  type Dispatch = (original: RpcRequest) => unknown;
  const reply = async (message: RpcRequest, dispatch: Dispatch) => {
    if (message.method === 'connect') return { ...object(dispatch(message)), guiToolWatchV1: true };
    if (!editable) return dispatch(message);
    const input = message.body as Record<string, unknown> | undefined;
    const cwd = String(input?.cwd);
    if (input?.operation === 'guiGitRepository') return { ...await git.repository(cwd), syncVersion: 1 };
    if (input?.operation === 'guiGitChanges') {
      window.chatTest.demoState().operations.push(input);
      return git.changes(cwd);
    }
    if (input?.operation !== GIT_WORKFLOW || (input.tool !== 'staging' && input.tool !== 'timeline')) {
      return dispatch(message);
    }
    window.chatTest.demoState().operations.push(input);
    return input.tool === 'timeline' ? timeline(cwd, input.request as TimelineRequest)
      : staging(cwd, input.request as StagingRequest);
  };
  window.demoHostRequest = (message, _owner, dispatch) => reply(message, dispatch);
  return (link: Pick<ChatLink, 'send'>, dispatch: Dispatch) => new ToolUpdateHost(async body => {
    const terminal = body.operation === 'guiTerminalList' || body.operation === 'guiTerminalRead';
    if (!terminal && !String(body.operation).startsWith('guiGit')) throw new Error('Unsupported test subscription');
    return reply({ kind: 'request', id: 'watch', method: 'request', body }, dispatch);
  }, event => link.send({ kind: 'event', event }));
}
