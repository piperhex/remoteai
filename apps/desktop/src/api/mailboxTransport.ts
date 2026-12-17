import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { waitWithSignal } from '../../../../shared/http/requestDeadline';
import { requireSecureMailServer, type MailRequest } from '../../../../shared/mailbox/client';
import { isHostedWebApp, invoke } from '../../../../shared/platform/localBackend';

type MailIdentity = { baseUrl: string; userId: string };
type CancelMailRead = 'cloud_cancel_mail_read' | 'cloud_cancel_mail_attachment';

export async function fetchDesktopMailRead<T>(
  identity: MailIdentity, path: string, signal: AbortSignal, cancelCommand: CancelMailRead = 'cloud_cancel_mail_read',
): Promise<T> {
  signal.throwIfAborted();
  if (isHostedWebApp) requireSecureMailServer(window.location.origin);
  const operationId = randomUUID();
  const cancel = () => {
    void invoke(cancelCommand, { identity, operationId }).catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await waitWithSignal(invoke<T>('cloud_mailbox',
      { identity, request: { path, method: 'GET', operationId } }, { signal }), signal);
  } finally { signal.removeEventListener('abort', cancel); }
}

export function desktopMailRequest(identity: MailIdentity): MailRequest {
  return <T>(...args: Parameters<MailRequest>) => {
    const [path, method, body, signal] = args;
    if (signal && method === 'GET') return fetchDesktopMailRead<T>(identity, path, signal);
    if (isHostedWebApp) requireSecureMailServer(window.location.origin);
    return invoke<T>('cloud_mailbox', { identity, request: { path, method, body } });
  };
}
