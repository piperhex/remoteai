import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type { AgentPermissionRequest, AgentTimelineItem } from '@getpaseo/protocol/agent-types';
import type { CliPermission } from '../../../shared/cli-gui/types';
import { projectDescription } from '../../../shared/cli-gui/projectDescription';
import { PROJECT_UNAVAILABLE } from '../../../shared/remote-chat/projectComputer';
import project from '../src-tauri/src/remote_command/project/project_tools.json';
import chrome from '../src-tauri/resources/chrome-extension/tools.json';
import { PROJECT_INSTRUCTIONS } from './project';

type Json = Record<string, unknown>;
export interface GeminiWorkspace { cwd: string; readOnly: boolean }
interface SavedCall { name: string; input: Json }
const PREFIX = 'mcp_remoteai_project_';
const READ = ['project_list', 'project_read'].map(name => PREFIX + name);
const TOOLS = new Set([...project.tools, ...chrome.tools].map(tool => PREFIX + tool.name));
const canonical = (name: string) => 'mcp__remoteai_project__' + name;
const object = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Json : {};

/** Gemini ACP omits structured tool input in permission requests and replay. Save only fields needed
 * to review a command, display a confirmed edit or identify the target. Never log browser form data. */
function displayInput(name: string, args: Json): Json {
  if (name.startsWith('browser_')) {
    const tabId = Number.isSafeInteger(args.tabId) ? args.tabId : undefined;
    const url = typeof args.url === 'string' && URL.canParse(args.url) ? new URL(args.url) : undefined;
    const target = url && ['https:', 'http:'].includes(url.protocol) ? url.origin + url.pathname : undefined;
    return { url: target, tabId };
  }
  if (name === 'project_execute') {
    if (typeof args.command !== 'string' || !args.command.trim()) throw new Error(PROJECT_UNAVAILABLE);
    return { command: args.command };
  }
  if (name !== 'project_list' && (typeof args.path !== 'string' || !args.path)) throw new Error(PROJECT_UNAVAILABLE);
  if (name === 'project_edit' || name === 'project_write') {
    if (typeof args.text !== 'string' || name === 'project_edit' && typeof args.oldText !== 'string') {
      throw new Error(PROJECT_UNAVAILABLE);
    }
    return { path: args.path, oldText: name === 'project_edit' ? args.oldText : undefined, text: args.text };
  }
  return { path: args.path };
}

/** A private Gemini home belongs to one account route. The real checkout is never trusted or opened here. */
export class GeminiProject {
  private readonly home: string;
  constructor(private root: string, id: string, readonly workspace: GeminiWorkspace) {
    if (!/^[a-f0-9-]{36}$/u.test(id)) throw new Error(PROJECT_UNAVAILABLE);
    this.home = join(root, 'gemini-projects', id);
  }

  environment() {
    return { GEMINI_CLI_HOME: this.home, GEMINI_CLI_TRUSTED_FOLDERS_PATH: join(this.home, 'folders.json') };
  }

  async prepare() {
    const { cwd } = this.workspace;
    const root = await realpath(join(this.root, 'workspaces'));
    const empty = async () => (await lstat(cwd)).isDirectory() && await realpath(cwd) === cwd
      && (await readdir(cwd)).length === 0;
    if (dirname(cwd) !== root || !/^chat-[a-z0-9]{6}$/iu.test(basename(cwd)) || !await empty().catch(() => false)) {
      throw new Error(PROJECT_UNAVAILABLE);
    }
    await mkdir(dirname(this.home), { mode: 0o700, recursive: true });
    await mkdir(this.home, { mode: 0o700 });
    await mkdir(join(this.home, 'calls'), { mode: 0o700 });
    // Only the empty directory created by CliWorkspaces may start the private stdio server.
    await writeFile(this.environment().GEMINI_CLI_TRUSTED_FOLDERS_PATH,
      JSON.stringify({ [cwd]: 'TRUST_FOLDER' }), { mode: 0o600, flag: 'wx' });
  }

  /** Gemini adds built-ins even if the ACP client advertises no local filesystem or terminal.
   * Limit both directions to the tools available for this specific model request. */
  restrict(body: Json) {
    const tools = Array.isArray(body.tools) ? body.tools : [];
    const allowed = new Set<string>();
    body.tools = tools.filter(tool => {
      const name = object(tool).name;
      if (typeof name !== 'string' || !TOOLS.has(name) || this.workspace.readOnly && !READ.includes(name)) {
        return false;
      }
      allowed.add(name);
      return true;
    });
    // Gemini's background routing and summarization calls have no declarations.
    if (tools.length) {
      if (!READ.every(name => allowed.has(name))) throw new Error(PROJECT_UNAVAILABLE);
      const plan = this.workspace.readOnly && 'Read-only plan. Inspect with project_list and project_read, '
        + 'then present the plan in your reply. Never create a plan file on this computer.';
      body.system = [body.system, PROJECT_INSTRUCTIONS, plan].filter(Boolean).join('\n');
      if (object(body.tool_choice).type === 'none') allowed.clear();
    }
    return async (parts: Json[]) => {
      for (const part of parts) {
        if (!part.functionCall) continue;
        const call = object(part.functionCall);
        if (typeof call.name !== 'string' || !allowed.has(call.name)) throw new Error(PROJECT_UNAVAILABLE);
        await this.capture(call, call.name);
      }
    };
  }

  private file(id: string) {
    return join(this.home, 'calls', createHash('sha256').update(id).digest('hex') + '.json');
  }

  private async capture(call: Json, fullName: string) {
    const name = fullName.slice(PREFIX.length);
    const input = displayInput(name, object(call.args));
    // Repeated upstream IDs must never point a new approval at a different operation.
    call.id = 'call_' + randomUUID();
    await writeFile(this.file(fullName + '__' + call.id), JSON.stringify({ name, input }),
      { mode: 0o600, flag: 'wx' });
  }

  private async lookup(id: unknown): Promise<SavedCall | undefined> {
    if (typeof id !== 'string' || !id.startsWith(PREFIX)) return;
    try {
      const call: SavedCall = JSON.parse(await readFile(this.file(id), 'utf8'));
      if (TOOLS.has(PREFIX + call.name) && id.startsWith(PREFIX + call.name + '__')) return call;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async permission(request: AgentPermissionRequest): Promise<CliPermission> {
    const call = await this.lookup(request.metadata?.toolCallId);
    const original = object(request.metadata?.rawRequest);
    const raw = object(original.toolCall);
    const mcp = object(object(object(raw._meta)['gemini-cli']).mcp);
    const verified = call && request.provider === 'acp' && request.kind === 'tool'
      && raw.toolCallId === request.metadata?.toolCallId
      && mcp.server_name === 'remoteai_project' && mcp.tool_name === call.name
      && Array.isArray(original.options) && original.options.some(option =>
        object(option).kind === 'allow_once' && object(option).optionId === 'proceed_once');
    const actions = (request.actions ?? []).filter(({ id, behavior }) =>
      id === 'cancel' && behavior === 'deny' || verified && id === 'proceed_once' && behavior === 'allow');
    return { id: request.id, title: call ? canonical(call.name) : 'Gemini CLI',
      description: call && projectDescription(call.name, call.input),
      actions: actions.map(({ id, behavior }) => ({ id, behavior, label: '' })) };
  }

  async timeline(item: AgentTimelineItem): Promise<AgentTimelineItem> {
    if (item.type !== 'tool_call') return item;
    const call = await this.lookup(item.callId);
    if (!call) return item;
    const name = canonical(call.name);
    if (item.detail.type !== 'plain_text' || call.name.startsWith('browser_') || call.name === 'project_list') {
      return { ...item, name };
    }
    return { ...item, name, detail: { type: 'unknown', input: call.input, output: item.detail.text } };
  }
}
