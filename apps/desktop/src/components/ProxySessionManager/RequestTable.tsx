import { memo, type KeyboardEvent } from "react";
import { Braces } from "lucide-react";
import type { Translate } from "../../i18n";
import type { ProxySessionRequest } from "../../types";
import { RequestSpeed, RequestTokenUsage } from "./sessionCells";
import {
  FirstResponseTime, FirstTokenTime, RequestReasoning, RequestStatus, ResponseTime, type RequestProps,
} from "./requestValues";
import { useRequestWindow } from "./useRequestWindow";
import styles from "./requests.module.less";

interface Props {
  requests: ProxySessionRequest[];
  selectedId?: number;
  onSelect: (id: number) => void;
  t: Translate;
}

type HeadProps = Pick<Props, "requests" | "t"> & { compact: boolean };

const RequestHead = memo(function RequestHead({ compact, t, requests }: HeadProps) {
  const model = compact ? "" : requests.reduce((longest, item) => {
    const name = item.model ?? "";
    return name.length > longest.length ? name : longest;
  }, "");
  return <thead>
    <tr aria-rowindex={1}>
      <th scope="col">{t("providers.proxy.sessionsRequestNumber")}</th>
      {!compact && <>
        <th scope="col">{t("providers.proxy.sessionsRequestStartedAt")}</th>
        <th scope="col">{t("providers.proxy.sessionsRequestStatusCode")}</th>
        <th scope="col" title={t("providers.proxy.sessionsRequestUpstreamProtocol")}>
          {t("providers.proxy.sessionsRequestProtocol")}
        </th>
        <th scope="col" data-reserve={model}>{t("providers.proxy.sessionsRequestModel")}</th>
        <th scope="col">{t("providers.proxy.sessionsRequestSpeed")}</th>
        <th scope="col">{t("providers.proxy.sessionsRequestReasoning")}</th>
        <th scope="col" className={styles.number}>{t("providers.proxy.sessionsRequestFirstResponseTime")}</th>
        <th scope="col" className={styles.number} title="TTFT">
          {t("providers.proxy.sessionsRequestFirstTokenTime")}
        </th>
        <th scope="col" className={styles.number}>{t("providers.proxy.sessionsRequestResponseTime")}</th>
        <th scope="col" className={styles.number}>{t("providers.proxy.sessionsRequestTokens")}</th>
      </>}
    </tr>
  </thead>;
});

function RequestCells({ request, t }: RequestProps) {
  const started = new Date(request.startedAt * 1_000);
  return <>
    <td title={started.toLocaleString()}>{started.toLocaleTimeString()}</td>
    <td><RequestStatus request={request} t={t} /></td>
    <td>{request.http?.protocol ?? "—"}</td>
    <td><span className={styles.model} title={request.model || undefined}>
      {request.model || t("providers.proxy.sessionsRequestUnknown")}
    </span></td>
    <td><RequestSpeed serviceTier={request.serviceTier} t={t} /></td>
    <td><RequestReasoning request={request} t={t} /></td>
    <td className={styles.number}><FirstResponseTime request={request} t={t} /></td>
    <td className={styles.number}><FirstTokenTime request={request} t={t} /></td>
    <td className={styles.number}><ResponseTime request={request} t={t} /></td>
    <td className={styles.number}><RequestTokenUsage request={request} t={t} /></td>
  </>;
}

interface RowProps extends RequestProps {
  index: number;
  compact: boolean;
  active: boolean;
  onSelect: Props["onSelect"];
}

// A poll replaces the entire history. Completed rows don't need to render their tooltips again.
const rowFields: (keyof ProxySessionRequest)[] = [
  "id", "startedAt", "statusCode", "statusText", "model", "serviceTier", "reasoningEffort", "firstResponseTimeMs",
  "firstTokenTimeMs", "responseTimeMs", "interrupted", "inputTokens", "outputTokens", "cachedTokens",
  "reasoningTokens", "totalTokens",
];

function sameRow(a: RowProps, b: RowProps) {
  if (a.index !== b.index || a.t !== b.t || a.compact !== b.compact ||
    a.active !== b.active || a.onSelect !== b.onSelect) return false;
  if (a.request === b.request) return true;
  if (!b.compact && b.request.responseTimeMs == null && !b.request.interrupted) return false;
  if (a.request.http?.protocol !== b.request.http?.protocol) return false;
  return rowFields.every(key => a.request[key] === b.request[key]);
}

const RequestRow = memo(function RequestRow({ request, index, compact, active, onSelect, t }: RowProps) {
  return <tr aria-rowindex={index + 2} data-striped={index % 2 === 1} data-active={active} onClick={(event) => {
    event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
    onSelect(request.id);
  }}>
    <td>
      <button type="button" aria-current={active} data-request-id={request.id} className={styles.name}
        data-failed={request.statusCode != null && request.statusCode >= 400}>
        <Braces size="1.1em" aria-hidden />#{request.id}
      </button>
    </td>
    {!compact && <RequestCells request={request} t={t} />}
  </tr>;
}, sameRow);

export function RequestTable({ requests, selectedId, onSelect, t }: Props) {
  const { viewport, onScroll, start, end, bodyStyle } = useRequestWindow(requests, selectedId);
  const compact = selectedId != null;

  function stepRequest(event: KeyboardEvent<HTMLTableElement>) {
    if (!(event.target instanceof HTMLButtonElement) || event.altKey || event.ctrlKey || event.metaKey) return;
    const row = event.target.closest("tr");
    if (!row) return;
    const index = start + row.sectionRowIndex;
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: requests.length - 1 }[event.key];
    if (next == null) return;
    event.preventDefault();
    const request = requests[next];
    if (!request) return;
    if (request.id === selectedId) {
      event.currentTarget.querySelector<HTMLButtonElement>('button[aria-current="true"]')?.focus();
    } else onSelect(request.id);
  }

  return (
    <div className={styles.list} ref={viewport} onScroll={onScroll}>
      <table className={styles.requests} aria-label={t("providers.proxy.sessionsRequestNumber")}
        aria-rowcount={requests.length + 1} onKeyDown={stepRequest}>
        <RequestHead compact={compact} t={t} requests={requests} />
        <tbody style={bodyStyle}>
          {requests.slice(start, end).map((request, offset) => (
            <RequestRow key={request.id} index={start + offset} request={request} t={t}
              compact={compact} active={request.id === selectedId} onSelect={onSelect} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
