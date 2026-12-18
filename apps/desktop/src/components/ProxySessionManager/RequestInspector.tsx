import { type ReactNode } from "react";
import { Button, Tabs } from "antd";
import { X } from "lucide-react";
import { RequestContent } from "./RequestContent";
import { formatResponseTime, RequestSpeed } from "./sessionCells";
import { FirstResponseTime, RequestReasoning, RequestStatus, ResponseTime, type RequestProps } from "./requestValues";
import styles from "./requests.module.less";

type Field = [string, ReactNode];

function Section({ title, fields }: { title: string; fields?: Field[] }) {
  if (!fields?.length) return null;
  return (
    <details className={styles.section} open>
      <summary>{title}</summary>
      <dl>
        {fields.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function RequestHeaders({ request, t }: RequestProps) {
  const { http } = request;
  const general: Field[] = [];
  if (http) {
    general.push([t("providers.proxy.sessionsRequestPath"), <code>{http.path}</code>]);
    general.push([t("providers.proxy.sessionsRequestMethod"), http.method]);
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
    <Section title={t("providers.proxy.sessionsHttpResponseHeaders")} fields={http?.responseHeaders} />
    <Section title={t("providers.proxy.sessionsHttpRequestHeaders")} fields={http?.requestHeaders} />
  </div>;
}

function Timing({ request, t }: RequestProps) {
  const firstToken = request.firstTokenTimeMs;
  const number = (value?: number | null) => value?.toLocaleString() ?? "—";
  return <div className={styles.scroll}>
    <Section title={t("providers.proxy.sessionsRequestTiming")} fields={[
      [t("providers.proxy.sessionsRequestStartedAt"), new Date(request.startedAt * 1_000).toLocaleString()],
      [t("providers.proxy.sessionsRequestFirstResponseTime"), <FirstResponseTime request={request} t={t} />],
      [t("providers.proxy.sessionsRequestFirstTokenTime"), firstToken == null ? "—" : formatResponseTime(firstToken)],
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
          children: <RequestHeaders key={request.id} request={request} t={t} /> },
        { key: "payload", label: t("providers.proxy.sessionsRequestPayload"), children: content("payload") },
        { key: "preview", label: t("providers.proxy.sessionsRequestPreview"), children: content("preview") },
        { key: "response", label: t("providers.proxy.sessionsRequestResponse"), children: content("response") },
        { key: "timing", label: t("providers.proxy.sessionsRequestTiming"),
          children: <Timing key={request.id} request={request} t={t} /> },
      ]} />
  );
}
