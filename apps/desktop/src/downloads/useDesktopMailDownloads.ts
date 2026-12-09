import { useEffect } from 'react';
import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { bindMailDownloads } from '../../../../shared/downloads/mailAttachments';
import { waitWithSignal } from '../../../../shared/http/requestDeadline';
import { mailboxCacheScope } from '../../../../shared/mailbox/browserCache';
import { MAIL_ATTACHMENT_LIMITS } from '../../../../shared/mailbox/attachments';
import { requireSecureMailServer } from '../../../../shared/mailbox/client';
import { isHostedWebApp, invoke } from '../../../../shared/platform/localBackend';
import type { CloudAuthState } from '../types';
import { authenticatedDownloadOwner } from './useDesktopDownloads';

type MailIdentity = { baseUrl: string; userId: string };
type MailBytes = { size: number; dataBase64: string };

export async function fetchDesktopMailAttachment(identity: MailIdentity, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (isHostedWebApp) requireSecureMailServer(window.location.origin);
  const operationId = randomUUID();
  const cancel = () => {
    void invoke('cloud_cancel_mail_attachment', { identity, operationId }).catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await waitWithSignal(invoke<MailBytes>('cloud_mailbox',
      { identity, request: { path, method: 'GET', operationId } }, { signal }), signal);
  } catch (error) {
    if (error === 'client.mail.attachmentTooLarge') throw new Error(error);
    throw error;
  } finally { signal.removeEventListener('abort', cancel); }
}

export function useDesktopMailDownloads(auth: CloudAuthState) {
  const owner = authenticatedDownloadOwner(auth);
  const { baseUrl, userId } = auth;
  useEffect(() => {
    const identity = mailboxCacheScope(baseUrl, userId);
    if (!owner || !identity || !baseUrl || !userId) return;
    return bindMailDownloads({ owner, identity, transfer: async (path, signal, consume) => {
      const result = await fetchDesktopMailAttachment({ baseUrl, userId }, path, signal);
      if (!Number.isSafeInteger(result.size) || result.size < 0 || result.size > MAIL_ATTACHMENT_LIMITS.downloadBytes
        || result.dataBase64.length !== Math.ceil(result.size / 3) * 4) {
        throw new Error('client.mail.attachmentDownloadFailed');
      }
      const blocks: BlobPart[] = [];
      const encodedBlock = 4 * 64 * 1024;
      for (let offset = 0; offset < result.dataBase64.length; offset += encodedBlock) {
        const binary = atob(result.dataBase64.slice(offset, offset + encodedBlock));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        blocks.push(bytes);
      }
      const body = new Blob(blocks);
      if (body.size !== result.size) throw new Error('client.mail.attachmentDownloadFailed');
      await consume(new Response(body, { headers: {
        'Content-Type': 'application/octet-stream', 'Content-Length': String(body.size),
      } }));
    } });
  }, [baseUrl, userId, owner]);
}
