import { useContext, useMemo, useState } from 'react';
import { BrowserNavigationContext } from '../../../../../shared/browser/BrowserNavigationProvider';
import { ComposeMail } from '../../../../../shared/mailbox/MailForms';
import { mailtoDraft } from '../../../../../shared/mailbox/mailtoDraft';
import { useMailbox } from '../../../../../shared/mailbox/useMailbox';
import { enqueueMailAttachment } from '../../../../../shared/downloads/mailAttachments';
import { MailHeading, MailWelcome } from '../../../../../shared/mailbox/MailElements';
import { createMailboxClient, requireSecureMailServer, type MailboxClient } from '../../../../../shared/mailbox/client';
import { browserMailboxCache, mailboxCacheScope } from '../../../../../shared/mailbox/browserCache';
import { MailboxPage } from '../../../../../shared/mailbox/MailboxPage';
import { displayText as t } from '../../../../../shared/localization/messages';
import { isDesktopApp, isHostedWebApp, invoke } from '../../../../../shared/platform/localBackend';
import { openExternalUrl } from '../../../../../shared/platform/openExternalUrl';

const openAuthorization = async (url: string) => {
  if (isDesktopApp) await openExternalUrl(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
};

function MailtoTab({ client, url, openUrl }: { client: MailboxClient; url: string; openUrl: (url: string) => Promise<void> }) {
  const mail = useMailbox(client, openAuthorization);
  const [sent, setSent] = useState(false);
  const draft = useMemo(() => mailtoDraft(url), [url]);
  return <section className="mailbox-page" aria-label={t('client.mail.compose')}>
    {mail.error && <p className="mail-feedback" role="alert">{t(mail.error)}</p>}
    {sent ? <p className="mail-feedback" role="status">{t('client.mail.sent')}</p> : mail.accounts.length
      ? <ComposeMail mail={mail} recipient={draft.to} initialSubject={draft.subject} initialBody={draft.body}
          openUrl={openUrl} handleAuxClick onSent={() => setSent(true)} />
      : <p className="mail-note">{t(mail.busy ? 'client.projectBrowser.loading' : 'client.mail.signIn')}</p>}
  </section>;
}

export function DesktopMailbox({ baseUrl, userId, onSignIn, onBack, onOpenBrowser }: {
  baseUrl?: string | null; userId?: string | null; onSignIn: () => void; onBack: () => void;
  onOpenBrowser: () => void;
}) {
  const browser = useContext(BrowserNavigationContext);
  const scope = mailboxCacheScope(baseUrl, userId);
  const cache = useMemo(() => browserMailboxCache(scope), [scope]);
  const client = useMemo(() => createMailboxClient((path, method, body) => {
    if (isHostedWebApp) requireSecureMailServer(window.location.origin);
    return invoke('cloud_mailbox', { identity: { baseUrl, userId }, request: { path, method, body } });
  }), [baseUrl, userId]);
  const openMessageUrl = async (url: string) => {
    if (!browser) throw new Error('Browser unavailable');
    if (url.startsWith('mailto:')) {
      browser.openResource({ url, key: url, title: t('client.mail.compose'),
        render: () => <MailtoTab client={client} url={url} openUrl={openMessageUrl} /> });
    } else browser.openWebsite(url, { resolved: true });
    onOpenBrowser();
  };
  if (baseUrl && userId) return <MailboxPage key={scope} client={client} cache={cache}
    onBack={onBack} openUrl={openAuthorization} openMessageUrl={isDesktopApp ? openMessageUrl : undefined}
    downloadAttachment={(message, file) => enqueueMailAttachment(scope, message, file)} />;
  return <section className="mailbox-page" aria-label={t('client.mail.title')}>
    <MailHeading title={t('client.mail.title')} back={onBack} />
    <MailWelcome signedOut action={onSignIn} />
  </section>;
}
