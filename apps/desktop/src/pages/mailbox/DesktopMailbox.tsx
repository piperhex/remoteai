import { useMemo } from 'react';
import { enqueueMailAttachment } from '../../../../../shared/downloads/mailAttachments';
import { MailHeading, MailWelcome } from '../../../../../shared/mailbox/MailElements';
import { createMailboxClient, requireSecureMailServer } from '../../../../../shared/mailbox/client';
import { browserMailboxCache, mailboxCacheScope } from '../../../../../shared/mailbox/browserCache';
import { MailboxPage } from '../../../../../shared/mailbox/MailboxPage';
import { displayText as t } from '../../../../../shared/localization/messages';
import { isDesktopApp, isHostedWebApp, invoke } from '../../../../../shared/platform/localBackend';
import { openExternalUrl } from '../../../../../shared/platform/openExternalUrl';

const openAuthorization = async (url: string) => {
  if (isDesktopApp) await openExternalUrl(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
};

export function DesktopMailbox({ baseUrl, userId, onSignIn, onBack }: {
  baseUrl?: string | null; userId?: string | null; onSignIn: () => void; onBack: () => void;
}) {
  const scope = mailboxCacheScope(baseUrl, userId);
  const cache = useMemo(() => browserMailboxCache(scope), [scope]);
  const client = useMemo(() => createMailboxClient((path, method, body) => {
    if (isHostedWebApp) requireSecureMailServer(window.location.origin);
    return invoke('cloud_mailbox', { identity: { baseUrl, userId }, request: { path, method, body } });
  }), [baseUrl, userId]);
  if (baseUrl && userId) return <MailboxPage key={scope} client={client} cache={cache}
    onBack={onBack} openUrl={openAuthorization}
    downloadAttachment={(message, file) => enqueueMailAttachment(scope, message, file)} />;
  return <section className="mailbox-page" aria-label={t('client.mail.title')}>
    <MailHeading title={t('client.mail.title')} back={onBack} />
    <MailWelcome signedOut action={onSignIn} />
  </section>;
}
