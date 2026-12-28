import { getLocale } from "../../../i18n";
import type { Translate } from "../../../i18n";
import type { Language } from "../../../i18n";
import type { CloudNotification } from "../../../types";
import { Webhook, ChevronRight } from "lucide-react";
import { displayText } from "../../../../../../shared/localization/messages";
import styles from "./index.module.less";

interface NotificationPanelProps {
  language: Language;
  notifications: CloudNotification[];
  onOpenLink: (link: string) => void;
  webhookPending: number;
  onOpenWebhook: () => void;
  t: Translate;
}

function normalizeHttpUrl(value: string | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

export function NotificationPanel(props: NotificationPanelProps) {
  const { language, notifications, onOpenLink, webhookPending, onOpenWebhook, t } = props;
  return (
    <section className={styles.notificationPanel} aria-label={t("notification.title")}>
      <div className={styles.notificationPanelHeader}>
        <strong>{t("notification.title")}</strong>
        {!webhookPending && <span>{t("notification.count", { count: notifications.length })}</span>}
      </div>
      <div className={styles.notificationList}>
        {webhookPending > 0 && <button type="button" className={styles.webhook} onClick={onOpenWebhook}>
          <Webhook size="1.3em" />
          <strong>{displayText('client.webhooks.title')}</strong>
          <span>{webhookPending}</span>
          {displayText('client.webhooks.openInbox')}
          <ChevronRight size="1.2em" />
        </button>}
        {notifications.map((notification) => {
          const title = language === "zh" ? notification.titleZh : notification.titleEn;
          const content = language === "zh" ? notification.contentZh : notification.contentEn;
          const linkLabel = (language === "zh"
            ? notification.linkLabelZh
            : notification.linkLabelEn).trim() || t("notification.learnMore");
          return (
            <article className={styles.notificationItem} key={notification.id}>
              <div className={styles.notificationItemHeading}>
                <strong>{title}</strong>
                <time dateTime={notification.publishedAt}>
                  {new Date(notification.publishedAt).toLocaleString(
                    getLocale(language),
                    { dateStyle: "medium", timeStyle: "short" },
                  )}
                </time>
              </div>
              <p>{content}</p>
              {normalizeHttpUrl(notification.link) && (
                <button type="button" onClick={() => onOpenLink(notification.link)}>
                  {linkLabel}
                </button>
              )}
            </article>
          );
        })}
        {!notifications.length && !webhookPending && <div className={styles.notificationEmpty}>
          {t("notification.empty")}
        </div>}
      </div>
    </section>
  );
}
