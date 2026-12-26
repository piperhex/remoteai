import type { AttachmentReference } from '../../../shared/conversation/attachmentTypes';
import type { DiscoveryRequest } from '../../../shared/conversation/discoveryDocument';

declare global {
  interface Window {
    discoveryAgent?: {
      threadId?: string;
      attachments?: AttachmentReference[];
      requestId?: string;
      command?: Record<string, unknown>;
      result?: { status: string; data?: string };
    };
  }
}

/** Only used in the isolated Discover test. The actual client handles the challenge and library editing. */
export function documentResponse(request: unknown) {
  if (typeof window === 'undefined' || !window.discoveryAgent) return;
  const agent = window.discoveryAgent;
  const { operation, attachments, messages } = request as {
    operation: string; attachments?: AttachmentReference[]; messages?: { attachments?: AttachmentReference[] }[];
  };
  if (operation === 'send' || operation === 'sendBatch' || operation === 'queueEnqueue') {
    agent.threadId = (request as { threadId: string }).threadId;
    agent.attachments = attachments ?? messages?.[0].attachments;
    if (operation === 'queueEnqueue') return { threads: {}, revision: 1 };
    return { turn: { id: 'example', status: 'inProgress', items: [] } };
  }
  if (operation !== 'discoveryDocument') return;
  const body = request as DiscoveryRequest;
  if (!agent.requestId || agent.requestId !== body.requestId
    || !agent.attachments?.some(file => file.discovery?.binding === body.binding)) throw new Error('Invalid target');
  if (body.action === 'claim') return agent.command;
  agent.result = body.result;
  return { ok: true };
}
