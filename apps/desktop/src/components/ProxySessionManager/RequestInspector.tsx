import { Fragment, type ReactNode } from "react";
import { Alert, Button, Spin, Tabs } from "antd";
import { X } from "lucide-react";
import { RequestContent } from "./RequestContent";
import { useRequestHeaders } from "./useRequestHeaders";
import { RequestSpeed } from "./sessionCells";
import {
  FirstResponseTime, FirstTokenTime, RequestReasoning, RequestStatus, ResponseTime, type RequestProps,
} from "./requestValues";
import styles from "./requests.module.less";

type Field = [string, ReactNode];

function Section({ title, fields, headers }: { title: ReactNode; fields?: Field[]; headers?: boolean }) {
  if (!fields?.length) return null;
  return (
    <details className={styles.section} open>
      <summary>{title}{headers && <span className={styles.fieldCount}>{fields.length}</span>}</summary>
      <dl className={headers ? styles.headerFields : undefined}>
        {fields.map(([name, value], index) => (
          <div key={`${index}-${name}`}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function HeaderSections({ sessionId, request, t }: RequestProps & { sessionId: string }) {
  const { details, failed, retry } = useRequestHeaders(sessionId, request);
  const legacy = request.http?.headerRevision == null;
  if (!legacy && !details && !failed) return <div className={styles.headerLoading}><Spin size="small" /></div>;
  const client = details ?? request.http;
  const upstream = details?.upstream ?? [];
  return <>
    {legacy && <p className={styles.headerNote}>{t("providers.proxy.sessionsHttpLegacyHeaders")}</p>}
    {failed && <Alert type="warning" showIcon message={t("providers.proxy.sessionsHttpHeadersUnavailable")}
      action={<Button size="small" onClick={retry}>{t("providers.proxy.sessionsRefresh")}</Button>} />}
    <Section headers title={t("providers.proxy.sessionsHttpResponseHeaders")} fields={client?.responseHeaders} />
    <Section headers title={t("providers.proxy.sessionsHttpRequestHeaders")} fields={client?.requestHeaders} />
    {upstream.map((exchange, index) => {
      const attempt = upstream.length > 1 ? <span className={styles.attempt}>#{index + 1}</span> : null;
      return <Fragment key={index}>
        <Section headers title={<>{t("providers.proxy.sessionsHttpUpstreamResponseHeaders")}{attempt}
          {exchange.statusCode != null && <span className={styles.attempt}>{exchange.statusCode}</span>}</>}
          fields={exchange.responseHeaders} />
        <Section headers title={<>{t("providers.proxy.sessionsHttpUpstreamRequestHeaders")}{attempt}</>}
          fields={exchange.requestHeaders} />
      </Fragment>;
    })}
  </>;
}

function RequestHeaders({ sessionId, request, t }: RequestProps & { sessionId: string }) {
  const { http } = request;
  const general: Field[] = [];
  if (http) {
    general.push([t("providers.proxy.sessionsRequestPath"), <code>{http.path}</code>]);
    general.push([t("providers.proxy.sessionsRequestMethod"), http.method]);
    general.push([t("providers.proxy.sessionsRequestUpstreamProtocol"), http.protocol ?? "—"]);
  }
  general.push([t("providers.proxy.sessionsRequestStatusCode"), <RequestStatus request={request} t={t} showReason />]);
  if (http?.clientAddress) general.push([t("providers.proxy.sessionsRequestClientAddress"), http.clientAddress]);
  general.push(
    [t("providers.proxy.sessionsRequestStartedAt"), new Date(request.startedAt * 1_000).toLocaleString()],
    [t("providers.proxy.sessionsRequestModel"), request.model || t("providers.proxy.sessionsRequestUnknown")],
    [t("providers.proxy.sessionsRequestSpeed"), <RequestSpeed serviceTier={request.serviceTier} t={t} />],
    [t("providers.proxy.sessionsRequestReasoning"), <RequestReasoning request={request} t={t} />],
  );
  return <div className={styles.scroll}>
    <Section title={t("providers.proxy.sessionsRequestGeneral")} fields={general} />
    <HeaderSections sessionId={sessionId} request={request} t={t} />
  </div>;
}

function Timing({ request, t }: RequestProps) {
  const number = (value?: number | null) => value?.toLocaleString() ?? "—";
  return <div className={styles.scroll}>
    <Section title={t("providers.proxy.sessionsRequestTiming")} fields={[
      [t("providers.proxy.sessionsRequestStartedAt"), new Date(request.startedAt * 1_000).toLocaleString()],
      [t("providers.proxy.sessionsRequestFirstResponseTime"), <FirstResponseTime request={request} t={t} />],
      [t("providers.proxy.sessionsRequestFirstTokenTime"), <FirstTokenTime request={request} t={t} />],
      [t("providers.proxy.sessionsRequestResponseTime"), <ResponseTime request={request} t={t} />],
    ]} />
    <Section title={t("providers.proxy.sessionsRequestTokensTooltip")} fields={[
      [t("providers.proxy.sessionsRequestTokens"), <b>{number(request.totalTokens)}</b>],
      [t("tokenUsage.input"), number(request.inputTokens)],
      [t("tokenUsage.output"), number(request.outputTokens)],
      [t("tokenUsage.reasoning"), number(request.reasoningTokens)],
      [t("tokenUsage.cached"), number(request.cachedTokens)],
    ]} />
  </div>;
}

export function RequestInspector({ sessionId, request, onClose, t }: RequestProps & {
  sessionId: string; onClose: () => void;
}) {
  const content = (view: "payload" | "preview" | "response") => (
    <RequestContent key={request.id} sessionId={sessionId} request={request} t={t} view={view} />
  );
  return (
    <Tabs className={styles.inspector} size="small" destroyOnHidden animated={false} tabBarGutter={18}
      tabBarExtraContent={{ left: (
        <Button type="text" size="small" icon={<X size="1.25em" />}
          aria-label={t("providers.proxy.sessionsRequestCloseInspector")} onClick={onClose} />
      ) }}
      items={[
        { key: "headers", label: t("providers.proxy.sessionsRequestHeaders"),
          children: <RequestHeaders key={request.id} sessionId={sessionId} request={request} t={t} /> },
        { key: "payload", label: t("providers.proxy.sessionsRequestPayload"), children: content("payload") },
        { key: "preview", label: t("providers.proxy.sessionsRequestPreview"), children: content("preview") },
        { key: "response", label: t("providers.proxy.sessionsRequestResponse"), children: content("response") },
        { key: "timing", label: t("providers.proxy.sessionsRequestTiming"),
          children: <Timing key={request.id} request={request} t={t} /> },
      ]} />
  );
}
