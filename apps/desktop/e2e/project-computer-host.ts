import type { CliRequest } from '../../../shared/cli-gui/types';
import { object, type RpcRequest } from '../../../shared/remote-chat/protocol';
import { receiveProjectOperation } from '../src/remoteChat/projectRelay';
import { desktopProjectRelay } from '../src/remoteChat/desktopProjectRelay';
import { createCliGuiFixture } from './cli-gui-fixture';
import { computers, project, viewer } from './project-computer-fixture';

const parameters = new URLSearchParams(location.search);
const agent = parameters.has('projectAgent');
const cli = createCliGuiFixture();
const relay = desktopProjectRelay();
const operations: Record<string, unknown>[] = [];
Object.assign(window, { projectFixture: { operations, calls: cli.calls } });
declare global {
  interface Window { projectFixture: { operations: Record<string, unknown>[]; calls: CliRequest[] } }
}

export function identity(args: object) {
  if (Reflect.get(args, 'expected') !== (agent ? undefined : viewer)) throw new Error('Wrong project computer');
  return { baseUrl: 'https://fixture.test', userId: 'owner' };
}

export async function serve(request: RpcRequest, owner: string, dispatch: (message: RpcRequest) => unknown) {
  const input = object(request.body);
  if (!agent) {
    if (input.operation !== 'agentProjectUi') throw new Error('Only project requests are allowed');
    const body = await receiveProjectOperation(input);
    operations.push(body);
    return project(body);
  }
  operations.push(input);
  if (input.operation === 'agentProjectForward') return relay.forward(owner, input).catch(error => {
    console.error('Project relay', error); throw error;
  });
  if (input.operation === 'remoteComputers') return computers();
  if (input.operation === 'cliGui') return cli.transport.request(input.request as CliRequest);
  if (input.operation === 'guiTerminalList') return [];
  return structuredClone(dispatch(request));
}
