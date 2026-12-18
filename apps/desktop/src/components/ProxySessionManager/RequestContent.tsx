import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Image, Spin } from "antd";
import { BodyTools, useBodySearch } from "./BodyTools";
import { formatRequestJson } from "./requestDocument";
import { useRequestJson, type BodySearch } from "./useRequestJson";
import type { Translate } from "../../i18n";
import type { ProxyConversationAttachment, ProxySessionRequest } from "../../types";
import { ConversationAttachment } from "./ConversationAttachment";
import type { RequestProps } from "./requestValues";
import { useRequestBody } from "./useRequestDetails";
import styles from "./conversation.module.less";

type View = "payload" | "response" | "preview";
const MAX_PREVIEW_CHARS = 256_000;
const MARKS_PER_PAGE = 1_000;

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

function highlightedText(text: string, search: BodySearch, start: number) {
  const { index, matches } = search;
  if (!matches.count) return text;
  const first = Math.floor(index / MARKS_PER_PAGE) * MARKS_PER_PAGE;
  const items: ReactNode[] = [];
  let cursor = 0;
  let position = first;
  for (const offset of matches.positions(first, MARKS_PER_PAGE)) {
    const local = offset - start;
    const active = position++ === index;
    if (local < 0) continue;
    if (local >= text.length) break;
    if (local > cursor) items.push(text.slice(cursor, local));
    cursor = local + matches.query.length;
    items.push(<mark className={styles.searchMatch} key={offset} aria-current={active || undefined}>
      {text.slice(local, cursor)}
    </mark>);
  }
  if (cursor < text.length) items.push(text.slice(cursor));
  return items;
}

function Attachments({ items, t }: { items?: ProxyConversationAttachment[]; t: Translate }) {
  if (!items?.length) return null;
  return <Image.PreviewGroup>
    <div className={styles.attachments}>
      {items.map((attachment, index) => (
        <ConversationAttachment key={attachment.id + "-" + index} attachment={attachment} index={index} t={t} />
      ))}
    </div>
  </Image.PreviewGroup>;
}

type BodyProps = { request: ProxySessionRequest; t: Translate; view: View };

function ResponseNotes({ request, t }: Omit<BodyProps, "view">) {
  return <>
    {request.interrupted && <Alert type="info" showIcon message={t("providers.proxy.conversationResponseInterrupted")} />}
    {request.responseTruncated && <Alert type="info" showIcon
      message={t("providers.proxy.conversationResponseTruncated")} />}
  </>;
}

function useBodyParts({ request, t, view }: BodyProps) {
  const responseEmpty = request.responseTimeMs == null && !request.interrupted
    ? t("providers.proxy.conversationResponsePending")
    : t("providers.proxy.conversationResponseEmpty");
  const input = request.conversation || t("providers.proxy.sessionsRequestConversationEmpty");
  const output = request.response || responseEmpty;
  // A live poll replaces the request object even when its selected text is unchanged.
  const firstText = view === "response" ? output : input;
  const secondText = view === "preview" ? output : null;
  return useMemo(() => {
    if (secondText == null) {
      return { first: firstText, second: null, raw: firstText, formatted: formatRequestJson(firstText) };
    }
    const first = previewText(firstText);
    const second = previewText(secondText);
    return { first, second, raw: first + "\n" + second, formatted: null };
  }, [firstText, secondText]);
}

function BodyViewer({ request, t, view }: BodyProps) {
  const [format, setFormat] = useState<"json" | "text">("json");
  const parts = useBodyParts({ request, t, view });
  const json = format === "json" ? parts.formatted : null;
  const search = useBodySearch(json ?? parts.raw);
  const label = t(view === "payload"
    ? "providers.proxy.sessionsRequestPayload" : "providers.proxy.sessionsRequestResponse");
  const folding = useRequestJson(json, label, search);
  const scroll = useRef<HTMLDivElement>(null);
  const response = view === "response";
  const preview = view === "preview";
  useLayoutEffect(() => {
    const active = scroll.current?.querySelector('mark[aria-current="true"]');
    active?.scrollIntoView?.({ block: "center" });
  }, [search.matches, search.index, search.revision, format]);

  return <div className={styles.viewer}>
    <BodyTools t={t} search={search} mode={parts.formatted ? format : null} onMode={setFormat}
      folding={folding} foldable={!!json?.includes("\n")} />
    <div ref={scroll} className={styles.scroll} data-preview={preview} data-json={!!json}>
      {preview && <strong>{t("providers.proxy.conversationInput")}</strong>}
      <div className={styles.content}>
        {response && <ResponseNotes request={request} t={t} />}
        <Attachments items={response ? request.outputAttachments : request.inputAttachments} t={t} />
        {!json && <pre className={styles.text}>{highlightedText(parts.first, search, 0)}</pre>}
      </div>
      {parts.second != null && <>
        <strong>{t("providers.proxy.conversationOutput")}</strong>
        <div className={styles.content}>
          <ResponseNotes request={request} t={t} />
          <Attachments items={request.outputAttachments} t={t} />
          <pre className={styles.text}>{highlightedText(parts.second, search, parts.first.length + 1)}</pre>
        </div>
      </>}
    </div>
    {json && <div className={styles.json} ref={folding.host} />}
  </div>;
}

export function RequestContent({ sessionId, request: summary, t, view }: RequestProps & {
  sessionId: string; view: View;
}) {
  const { body: request, error, retry } = useRequestBody(sessionId, summary, t);
  if (error) return <Alert type="error" showIcon message={error}
    action={<Button size="small" onClick={retry}>{t("providers.proxy.sessionsRefresh")}</Button>} />;
  if (!request) return <div className={styles.loading}><Spin /></div>;
  return <BodyViewer request={request} t={t} view={view} />;
}
