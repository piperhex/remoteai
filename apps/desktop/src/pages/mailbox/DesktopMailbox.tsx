import { useContext, useMemo, useState } from 'react';
import { BrowserNavigationContext } from '../../../../../shared/browser/BrowserNavigationProvider';
import { BrowserClientContext } from '../../../../../shared/file-preview/workspace/browserClient';
import { randomUUID } from '../../../../../shared/crypto/randomUUID';
import { useDesktopLayout } from '../../../../../shared/layout/useDesktopLayout';
import { ComposeMail } from '../../../../../shared/mailbox/MailForms';
import { mailtoDraft } from '../../../../../shared/mailbox/mailtoDraft';
import { useMailbox } from '../../../../../shared/mailbox/useMailbox';
import { useMailboxSession, type MailboxSession } from '../../../../../shared/mailbox/useMailboxSession';
import { enqueueMailAttachment } from '../../../../../shared/downloads/mailAttachments';
import { MailHeading, MailWelcome } from '../../../../../shared/mailbox/MailElements';
import { createMailboxClient, requireSecureMailServer, type MailboxClient } from '../../../../../shared/mailbox/client';
import { browserMailboxCache, mailboxCacheScope } from '../../../../../shared/mailbox/browserCache';
import { MailboxPage } from '../../../../../shared/mailbox/MailboxPage';
import { displayText as t } from '../../../../../shared/localization/messages';
import { isDesktopApp, isHostedWebApp, invoke } from '../../../../../shared/platform/localBackend';

const openWebMessage = async (url: string) => { window.open(url, '_blank', 'noopener,noreferrer'); };

function MailtoTab({ client, scope, url, openUrl }: {
  client: MailboxClient; scope: string; url: string; openUrl: (url: string) => Promise<void>;
}) {
  const mail = useMailbox(client, openUrl, browserMailboxCache(scope), false);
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

export function useDesktopMailbox(baseUrl?: string | null, userId?: string | null) {
  const client = useMemo(() => baseUrl && userId ? createMailboxClient((path, method, body) => {
    if (isHostedWebApp) requireSecureMailServer(window.location.origin);
    return invoke('cloud_mailbox', { identity: { baseUrl, userId }, request: { path, method, body } });
  }) : undefined, [baseUrl, userId]);
  const cache = useMemo(() => browserMailboxCache(mailboxCacheScope(baseUrl, userId)), [baseUrl, userId]);
  return useMailboxSession(client, cache);
}

export function DesktopMailbox({ baseUrl, userId, mailbox, active, onSignIn, onBack, onOpenBrowser }: {
  mailbox?: MailboxSession; active?: boolean;
  baseUrl?: string | null; userId?: string | null; onSignIn: () => void; onBack: () => void;
  onOpenBrowser: () => void;
}) {
  const desktop = useDesktopLayout();
  const browser = useContext(BrowserNavigationContext);
  const browserClient = useContext(BrowserClientContext);
  const scope = mailboxCacheScope(baseUrl, userId);
  const openMailTab = async (url: string) => {
    if (!browser || !mailbox) throw new Error('Browser unavailable');
    if (url.startsWith('mailto:')) {
      browser.openResource({ url, key: url, title: t('client.mail.compose'),
        render: () => <MailtoTab client={mailbox.client} scope={scope} url={url} openUrl={openMailTab} /> });
    } else browser.openWebsite(url, { resolved: true });
    onOpenBrowser();
  };
  const openConnectionUrl = async (url: string) => {
    if (!isHostedWebApp) return openMailTab(url);
    if (!browser) throw new Error('Browser unavailable');
    // Hosted pages run third-party websites on the serving computer's built-in browser.
    const requestId = randomUUID();
    const { tab } = await browserClient.request({ threadId: `mailbox-${requestId}`,
      command: { action: 'open', destination: 'standalone', url, requestId } });
    if (!tab) throw new Error('Browser unavailable');
    browser.openManaged(tab, browserClient);
    onOpenBrowser();
  };
  if (mailbox) return <MailboxPage key={scope} client={mailbox} active={active}
    onBack={onBack} openUrl={openWebMessage} openConnectionUrl={openConnectionUrl}
    openMessageUrl={isDesktopApp ? openMailTab : undefined}
    downloadAttachment={(message, file) => enqueueMailAttachment(scope, message, file)} />;
  return <section className="mailbox-page" aria-label={t('client.mail.title')}>
    {!desktop && <MailHeading title={t('client.mail.title')} back={onBack} />}
    <MailWelcome signedOut action={onSignIn} />
  </section>;
}
