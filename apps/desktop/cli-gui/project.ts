import { isAbsolute } from 'node:path';
import type { PaseoAgentConfig } from '@getpaseo/client';
import type { CliRequest } from '../../../shared/cli-gui/types';
import { projectLocation, projectRelative, PROJECT_PREFIX, PROJECT_UNAVAILABLE }
  from '../../../shared/remote-chat/projectComputer';
import type { AttachmentReference } from '../../../shared/conversation/attachmentTypes';
import { externalPrompt } from '../../../shared/cli-gui/filePrompt';

interface ProjectLaunch { command: string; argument: string }
export const PROJECT_INSTRUCTIONS = 'The project is on a different computer. Only use the remoteai_project tools '
  + 'for files, Git, commands and Chrome. Use project_list first to learn the working directory and OS. '
  + 'The agent machine has no copy. Never substitute its files, shell or browser. If the project '
  + 'computer is unavailable, report that and stop. Verify writes before any retry.';

type Create = Extract<CliRequest, { action: 'create' }> & { projectLaunch?: ProjectLaunch };

/** The native worker provides a private helper. This is intentionally absent from the public request contract. */
export function projectConfiguration(request: Create): Partial<PaseoAgentConfig> {
  const launch = request.projectLaunch;
  if (!request.cwd.startsWith(PROJECT_PREFIX) && !launch) return {};
  if (!launch || !isAbsolute(launch.command) || !/^--remote-project-mcp=[0-9a-f-]{36}$/u.test(launch.argument)
    || !['claude', 'gemini'].includes(request.engine) || request.phone || !projectLocation(request.cwd)) {
    throw new Error(PROJECT_UNAVAILABLE);
  }
  return {
    mcpServers: { remoteai_project: { type: 'stdio', command: launch.command, args: [launch.argument],
      alwaysLoad: true } },
    systemPrompt: PROJECT_INSTRUCTIONS,
    options: request.engine === 'gemini' ? {
      supportsMcpServers: true,
      clientCapabilities: { terminal: false, fs: { readTextFile: false, writeTextFile: false } },
    } : {
      extraArgs: { 'strict-mcp-config': null, tools: '' },
      disallowedTools: ['Bash', 'PowerShell', 'Write', 'Edit', 'Read', 'NotebookEdit', 'Glob', 'Grep', 'Agent',
        'Task', 'WebFetch', 'WebSearch', 'EnterWorktree', 'ExitWorktree'],
    },
  };
}

/** A different operating system may own this directory, including a path that also exists on the agent PC. */
export function agentDirectory(cwd?: string) {
  if (!cwd?.startsWith(PROJECT_PREFIX)) return cwd;
  if (!projectLocation(cwd)) throw new Error(PROJECT_UNAVAILABLE);
  return undefined;
}

export function projectPrompt(key: string | undefined, text: string, files: AttachmentReference[]) {
  if (!key) {
    if (files.some(item => !isAbsolute(item.path))) throw new Error('client.cliGui.invalidRequest');
    return externalPrompt(text, files);
  }
  const project = projectLocation(key);
  if (!project) throw new Error(PROJECT_UNAVAILABLE);
  if (!files.length) return text;
  const selected = files.map(item => {
    if ((item.kind !== 'file' && item.kind !== 'folder') || item.data !== undefined) {
      throw new Error('client.cliGui.unsupportedContent');
    }
    return { kind: item.kind, path: projectRelative(project, item.path) };
  });
  // Avoid native @file expansion against a same-named file on the agent.
  return [text, 'References on the project computer (use remoteai_project tools):', JSON.stringify(selected)]
    .filter(Boolean).join('\n');
}
