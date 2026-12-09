import { useMemo } from 'react';
import { ChevronLeft, Mail } from 'lucide-react';
import { createMailboxClient, requireSecureMailServer } from '../../../../../shared/mailbox/client';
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
  const client = useMemo(() => createMailboxClient((path, method, body) => {
    if (isHostedWebApp) requireSecureMailServer(window.location.origin);
    return invoke('cloud_mailbox', { identity: { baseUrl, userId }, request: { path, method, body } });
  }), [baseUrl, userId]);
  if (baseUrl && userId) return <MailboxPage client={client} onBack={onBack} openUrl={openAuthorization} />;
  return <section className="mailbox-page" aria-label={t('client.mail.title')}>
    <header className="mail-heading"><button className="mail-icon" aria-label={t('client.discovery.back')}
      onClick={onBack}><ChevronLeft /></button><h1>{t('client.mail.title')}</h1></header>
    <div className="mail-signin"><span className="mail-emblem"><Mail /></span><h2>{t('client.mail.signIn')}</h2>
      <button className="mail-primary" onClick={onSignIn}>{t('client.app.signIn')}</button></div>
  </section>;
}
