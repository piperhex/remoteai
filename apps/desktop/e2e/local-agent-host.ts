import type { Channel } from '@tauri-apps/api/core';
import type { SavedReviewTarget } from '../../../shared/conversation/savedReview';
import { AGENT_DISCARD, AGENT_RESULT, AGENT_STAGE, object, type RpcRequest }
  from '../../../shared/remote-chat/protocol';
import { AgentCommandHost } from '../src/remoteChat/agentCommandHost';
import { cliGitStatus } from './cli-gui-fixture';

const commands = new AgentCommandHost();
const parameters = new URLSearchParams(location.search);
const project = parameters.has('projectAgent') || parameters.has('projectTarget')
  ? await import('./project-computer-host') : undefined;
if (parameters.has('projectAgent')) await import('./remote-gui-native-fixture');
const native = Reflect.get(window, '__TAURI_INTERNALS__');
const channels = new Map<string, Channel<string>>();
const received: string[] = [];
const seen = new Map<string, Promise<unknown>>();
const reviewRequests: SavedReviewTarget[] = [];
let archive: { threadId: string; turnId: string; diffs: string[] } | undefined;

declare global {
  interface Window {
    remoteAgentHost: { run: (ticket: string) => void; received: string[]; archiveReview: () => void;
      reviewRequests: SavedReviewTarget[] };
  }
}

// Simulate only native Channel registration. The UI, chat link and one-shot stage/read lifecycle run as shipped.
Object.assign(window, { __TAURI_INTERNALS__: {
  transformCallback: () => 1,
  invoke: async (command: string, args: { dispatch: Channel<string>; ticket: string }) => {
    if (command === 'agent_project_identity' && project) return project.identity(args);
    if (command === 'agent_hub_discard_command') return channels.delete(args.ticket);
    if (command !== 'agent_hub_stage_command' && native) return native.invoke(command, args);
    if (command !== 'agent_hub_stage_command') throw new Error(command);
    const ticket = crypto.randomUUID();
    channels.set(ticket, args.dispatch);
    return ticket;
  },
} });
window.remoteAgentHost = {
  received, reviewRequests,
  archiveReview() {
    const thread = window.chatTest.demoState().threads[0];
    const turn = thread.turns!.at(-1)!;
    archive = { threadId: thread.id, turnId: turn.id, diffs: turn.diff!.split(/(?=^diff --git )/mu) };
    turn.diff = undefined;
    turn.items = turn.items.filter(item => item.type !== 'fileChange');
    turn.reviewDeferred = 'net';
    turn.reviewCwd = thread.cwd;
    turn.reviewHasEdits = true;
  },
  run(ticket) {
    const channel = channels.get(ticket);
    if (!channel) throw new Error('Unexpected command ticket');
    channels.delete(ticket);
    channel.onmessage(ticket);
  },
};

function savedReview(target: SavedReviewTarget) {
  if (!archive || target.threadId !== archive.threadId || target.turnId !== archive.turnId) {
    throw new Error('Unknown archived review');
  }
  reviewRequests.push(target);
  if (target.file == null) {
    return { files: archive.diffs.map(diff => ({
      header: diff.split('@@')[0].trimEnd(),
      added: diff.match(/^\+(?!\+\+)/gmu)?.length ?? 0,
      removed: diff.match(/^-(?!--)/gmu)?.length ?? 0,
    })), next: null };
  }
  const diff = archive.diffs[target.file];
  const next = diff.indexOf('+const delay');
  return !target.offset && next > 0 ? { text: diff.slice(0, next), next }
    : { text: diff.slice(target.offset), next: null };
}

async function handle(message: RpcRequest, owner: string, dispatch: (original: RpcRequest) => unknown) {
  if (message.method === 'connect') return { ...object(dispatch(message)), agentCommandsV1: true,
    ...(project && { agentProjectsV1: true, codexProjectsV1: true,
      geminiProjectsV1: true, conversationToolsV1: true }) };
  const run = (original: RpcRequest) => project
    ? project.serve(original, owner, dispatch) : structuredClone(dispatch(original));
  const input = object(message.body);
  if (input.operation === 'guiGitWorkspace' && object(input.request).operation === 'status') {
    return cliGitStatus(String(object(input.request).cwd));
  }
  if (input.operation === 'savedTurnReview') return savedReview(input as unknown as SavedReviewTarget);
  if (input.operation === AGENT_STAGE) return commands.stage(message, { owner, current: () => true,
    dispatch: async original => {
      received.push(String(object(original.body).operation ?? original.method));
      return run(original);
    },
  });
  if (input.operation === AGENT_RESULT) return commands.read(input.ticket, owner);
  if (input.operation === AGENT_DISCARD) return commands.discard(input.ticket, owner);
  return run(message);
}

window.demoHostRequest = (message, owner, dispatch) => {
  const key = JSON.stringify([owner, message.id]);
  const existing = seen.get(key);
  if (existing) return existing;
  const response = handle(message, owner, dispatch);
  seen.set(key, response);
  return response;
};
await import('./chat-harness');
const thread = window.chatTest.demoState().threads[0];
thread.preview = '查看当前的重试策略。';
thread.turns![0].items = [
  { id: 'question', type: 'userMessage', content: [{ type: 'text', text: thread.preview }] },
  { id: 'answer', type: 'agentMessage', text: '当前只会重试 1 次。' },
];
