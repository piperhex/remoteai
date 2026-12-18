import { memo, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { Braces } from "lucide-react";
import type { Translate } from "../../i18n";
import type { ProxySessionRequest } from "../../types";
import { RequestSpeed, RequestTokenUsage } from "./sessionCells";
import { FirstResponseTime, RequestReasoning, RequestStatus, ResponseTime, type RequestProps } from "./requestValues";
import styles from "./requests.module.less";

interface Props {
  requests: ProxySessionRequest[];
  selectedId?: number;
  onSelect: (id: number) => void;
  t: Translate;
}

function RequestHead({ compact, t }: { compact: boolean; t: Translate }) {
  return <thead>
    <tr>
      <th scope="col">{t("providers.proxy.sessionsRequestNumber")}</th>
      {!compact && <>
        <th scope="col">{t("providers.proxy.sessionsRequestStartedAt")}</th>
        <th scope="col">{t("providers.proxy.sessionsRequestStatusCode")}</th>
        <th scope="col">{t("providers.proxy.sessionsRequestModel")}</th>
        <th scope="col">{t("providers.proxy.sessionsRequestSpeed")}</th>
        <th scope="col">{t("providers.proxy.sessionsRequestReasoning")}</th>
        <th scope="col" className={styles.number}>{t("providers.proxy.sessionsRequestFirstResponseTime")}</th>
        <th scope="col" className={styles.number}>{t("providers.proxy.sessionsRequestResponseTime")}</th>
        <th scope="col" className={styles.number}>{t("providers.proxy.sessionsRequestTokens")}</th>
      </>}
    </tr>
  </thead>;
}

function RequestCells({ request, t }: RequestProps) {
  const started = new Date(request.startedAt * 1_000);
  return <>
    <td title={started.toLocaleString()}>{started.toLocaleTimeString()}</td>
    <td><RequestStatus request={request} t={t} /></td>
    <td><span className={styles.model} title={request.model || undefined}>
      {request.model || t("providers.proxy.sessionsRequestUnknown")}
    </span></td>
    <td><RequestSpeed serviceTier={request.serviceTier} t={t} /></td>
    <td><RequestReasoning request={request} t={t} /></td>
    <td className={styles.number}><FirstResponseTime request={request} t={t} /></td>
    <td className={styles.number}><ResponseTime request={request} t={t} /></td>
    <td className={styles.number}><RequestTokenUsage request={request} t={t} /></td>
  </>;
}

interface RowProps extends RequestProps {
  compact: boolean;
  active: boolean;
  onSelect: Props["onSelect"];
}

// A poll replaces the entire history. Completed rows don't need to render their tooltips again.
const rowFields: (keyof ProxySessionRequest)[] = [
  "id", "startedAt", "statusCode", "statusText", "model", "serviceTier", "reasoningEffort", "firstResponseTimeMs",
  "responseTimeMs", "interrupted", "inputTokens", "outputTokens", "cachedTokens", "reasoningTokens", "totalTokens",
];

const RequestRow = memo(function RequestRow({ request, compact, active, onSelect, t }: RowProps) {
  return <tr data-active={active} onClick={(event) => {
    event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
    onSelect(request.id);
  }}>
    <td>
      <button type="button" aria-current={active} className={styles.name}
        data-failed={request.statusCode != null && request.statusCode >= 400}>
        <Braces size="1.1em" aria-hidden />#{request.id}
      </button>
    </td>
    {!compact && <RequestCells request={request} t={t} />}
  </tr>;
}, (a, b) => a.t === b.t && a.compact === b.compact && a.active === b.active && a.onSelect === b.onSelect
  && (b.compact || b.request.responseTimeMs != null || !!b.request.interrupted)
  && rowFields.every((key) => a.request[key] === b.request[key]));

function stepRequest(event: KeyboardEvent<HTMLTableElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (!(event.target instanceof HTMLButtonElement)) return;
  const row = event.target.closest("tr");
  const next = event.key === "ArrowDown" ? row?.nextElementSibling : row?.previousElementSibling;
  const button = next?.querySelector("button");
  event.preventDefault();
  button?.focus();
  button?.click();
}

export function RequestTable({ requests, selectedId, onSelect, t }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const compact = selectedId != null;

  useLayoutEffect(() => {
    if (!compact) return;
    viewport.current?.querySelector('button[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [compact, selectedId]);

  return (
    <div className={styles.list} ref={viewport}>
      <table className={styles.requests} aria-label={t("providers.proxy.sessionsRequestNumber")}
        onKeyDown={stepRequest}>
        <RequestHead compact={compact} t={t} />
        <tbody>
          {requests.map((request) => <RequestRow key={request.id} request={request} t={t}
            compact={compact} active={request.id === selectedId} onSelect={onSelect} />)}
        </tbody>
      </table>
    </div>
  );
}
