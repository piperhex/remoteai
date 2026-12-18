import { useMemo, useState, type ReactNode } from "react";
import { Alert, Image, Input } from "antd";
import { Search } from "lucide-react";
import type { Translate } from "../../i18n";
import type { ProxyConversationAttachment } from "../../types";
import { ConversationAttachment } from "./ConversationAttachment";
import type { RequestProps } from "./requestValues";
import styles from "./conversation.module.less";

type View = "payload" | "response" | "preview";
const MAX_PREVIEW_CHARS = 256_000;
const MAX_HIGHLIGHT_PARTS = 2_000;

function messageText(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || depth > 8) return "";
  if (Array.isArray(value)) {
    return value.map((item) => messageText(item, depth + 1)).filter(Boolean).join("\n\n");
  }
  const record = value as Record<string, unknown>;
  const content = record.output_text ?? record.output ?? record.choices ?? record.message
    ?? record.content ?? record.text ?? record.prompt ?? record.error;
  return messageText(content, depth + 1);
}

function previewText(text: string) {
  if (text.length > MAX_PREVIEW_CHARS) return text;
  try {
    return messageText(JSON.parse(text)) || text;
  } catch {
    // Stream fragments and truncated records may only be available as plain text.
    return text;
  }
}

function highlightConversation(value: string, query: string): ReactNode {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) return value;
  const lowerValue = value.toLocaleLowerCase();
  const lowerQuery = normalizedQuery.toLocaleLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchIndex = lowerValue.indexOf(lowerQuery, cursor);
  while (matchIndex !== -1 && parts.length < MAX_HIGHLIGHT_PARTS) {
    if (matchIndex > cursor) parts.push(value.slice(cursor, matchIndex));
    parts.push(
      <mark key={matchIndex} className={styles.searchMatch}>
        {value.slice(matchIndex, matchIndex + normalizedQuery.length)}
      </mark>,
    );
    cursor = matchIndex + normalizedQuery.length;
    matchIndex = lowerValue.indexOf(lowerQuery, cursor);
  }
  if (cursor < value.length) parts.push(value.slice(cursor));
  return parts.length ? parts : value;
}

interface ContentProps {
  text: string;
  attachments?: ProxyConversationAttachment[];
  query: string;
  preview: boolean;
  t: Translate;
}

function ConversationContent({ text, attachments = [], query, preview, t }: ContentProps) {
  const highlighted = useMemo(() => highlightConversation(preview ? previewText(text) : text, query),
    [preview, text, query]);
  return (
    <div className={styles.content}>
      {attachments.length > 0 && (
        <Image.PreviewGroup>
          <div className={styles.attachments}>
            {attachments.map((attachment, index) => (
              <ConversationAttachment key={`${attachment.id}-${index}`}
                attachment={attachment} index={index} t={t} />
            ))}
          </div>
        </Image.PreviewGroup>
      )}
      <pre className={styles.text}>{highlighted}</pre>
    </div>
  );
}

export function RequestContent({ request, t, view }: RequestProps & { view: View }) {
  const [query, setQuery] = useState("");
  const preview = view === "preview";
  const responseEmpty = request.responseTimeMs == null && !request.interrupted
    ? t("providers.proxy.conversationResponsePending")
    : t("providers.proxy.conversationResponseEmpty");
  return (
    <div className={styles.viewer}>
      <div className={styles.search}>
        <Input allowClear size="small" prefix={<Search size="1.1em" />} value={query}
          aria-label={t("providers.proxy.sessionsRequestConversationSearch")}
          placeholder={t("providers.proxy.sessionsRequestConversationSearch")}
          onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className={styles.scroll} data-preview={preview}>
        {view !== "response" && <>
          {preview && <strong>{t("providers.proxy.conversationInput")}</strong>}
          <ConversationContent text={request.conversation || t("providers.proxy.sessionsRequestConversationEmpty")}
            attachments={request.inputAttachments} query={query} preview={preview} t={t} />
        </>}
        {view !== "payload" && <>
          {preview && <strong>{t("providers.proxy.conversationOutput")}</strong>}
          {request.interrupted && <Alert type="info" showIcon
            message={t("providers.proxy.conversationResponseInterrupted")} />}
          {request.responseTruncated && <Alert type="info" showIcon
            message={t("providers.proxy.conversationResponseTruncated")} />}
          <ConversationContent text={request.response || responseEmpty}
            attachments={request.outputAttachments} query={query} preview={preview} t={t} />
        </>}
      </div>
    </div>
  );
}
