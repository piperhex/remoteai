import type { AttachmentReference } from '../../../shared/conversation/attachmentTypes';
import type { DiscoveryRequest } from '../../../shared/conversation/discoveryDocument';
import type { ChatLink } from '../../../shared/remote-chat/link';
import { QUEUE_EVENT } from '../../../shared/remote-chat/queue';

declare global {
  interface Window {
    discoveryAgent?: {
      threadId?: string;
      attachments?: AttachmentReference[];
      deliveries?: { operation: string; threadId: string; text: string }[];
      holdSend?: boolean;
      releaseSend?: () => void | Promise<void>;
      requestId?: string;
      command?: Record<string, unknown>;
      result?: { status: string; data?: string };
    };
  }
}

/** Only used in the isolated Discover test. The actual client handles the challenge and library editing. */
export function documentResponse(request: unknown, link?: Pick<ChatLink, 'send'>) {
  if (typeof window === 'undefined' || !window.discoveryAgent) return;
  const agent = window.discoveryAgent;
  const { operation, threadId, text, attachments, messages } = request as {
    operation: string; threadId: string; text: string;
    attachments?: AttachmentReference[]; messages?: { attachments?: AttachmentReference[] }[];
  };
  if (operation === 'send' || operation === 'sendBatch' || operation === 'queueEnqueue') {
    agent.deliveries?.push({ operation, threadId, text });
    agent.threadId = threadId;
    agent.attachments = attachments ?? messages?.[0].attachments;
    // Local clients run the real desktop queue. Only the remote peer needs to simulate its snapshots.
    if (agent.holdSend && operation === 'sendBatch') {
      return new Promise(resolve => {
        agent.releaseSend = () => resolve({ turn: { id: 'follow-up', status: 'inProgress', items: [] } });
      });
    }
    if (agent.holdSend && operation === 'queueEnqueue' && link) {
      const entry = { id: 'queued', text, busy: true, imageCount: 0, attachmentCount: attachments?.length ?? 0 };
      agent.releaseSend = () => link.send({ kind: 'event', event: {
        method: QUEUE_EVENT, params: { revision: 2, threads: {} },
      } });
      return { threads: { [threadId]: [entry] }, revision: 1 };
    }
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
