import { projectDescription } from '../../../shared/cli-gui/projectDescription';
import type { AgentPermissionRequest, AgentTimelineItem, ToolCallDetail } from '@getpaseo/protocol/agent-types';

const PREFIX = 'mcp__remoteai_project__';
type ToolItem = Extract<AgentTimelineItem, { type: 'tool_call' }>;

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function output(value: unknown) {
  const result = fields(value).output ?? value;
  if (typeof result === 'string') {
    try { return fields(JSON.parse(result)); } catch { return {}; }
  }
  return fields(result);
}

/** Decode only the private server's known reply shapes. Failed or incomplete saves never count as changes. */
export function projectDetail(item: ToolItem): ToolCallDetail {
  const detail = item.detail;
  if (!item.name.startsWith(PREFIX) || detail.type !== 'unknown') return detail;
  const operation = item.name.slice(PREFIX.length);
  const input = fields(detail.input);
  const reply = output(detail.output);
  if (operation === 'project_execute' && typeof input.command === 'string') {
    const data = fields(reply.data);
    const text = [data.stdout, data.stderr, reply.error].filter(line => typeof line === 'string' && line).join('\n');
    if (item.status !== 'running' && !text && typeof data.exitCode !== 'number') return detail;
    return { type: 'shell', command: input.command, output: text,
      exitCode: typeof data.exitCode === 'number' ? data.exitCode : null };
  }
  if (typeof input.path !== 'string' || !input.path || item.status !== 'completed'
    || typeof reply.revision !== 'string' || !reply.revision) return detail;
  const filePath = input.path;
  if (operation === 'project_read' && typeof reply.text === 'string') {
    return { type: 'read', filePath, content: reply.text };
  }
  if (typeof input.text !== 'string') return detail;
  if (operation === 'project_edit' && typeof input.oldText === 'string') {
    return { type: 'edit', filePath, oldString: input.oldText, newString: input.text };
  }
  if (operation === 'project_write') return { type: 'write', filePath, content: input.text };
  return detail;
}

/** Show the exact command and the proposed file change before the user decides. Keep browser form data private. */
export function projectPermission(request: AgentPermissionRequest) {
  if (!request.name.startsWith(PREFIX)) return;
  const name = request.name.slice(PREFIX.length);
  const input = request.input ?? fields(request.detail?.type === 'unknown' ? request.detail.input : undefined);
  return projectDescription(name, input);
}
