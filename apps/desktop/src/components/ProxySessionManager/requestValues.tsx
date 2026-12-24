import type { Translate } from "../../i18n";
import type { ProxySessionRequest } from "../../types";
import { formatResponseTime } from "./sessionCells";
import styles from "./requests.module.less";

export interface RequestProps {
  request: ProxySessionRequest;
  t: Translate;
}

function pending(request: ProxySessionRequest) {
  return request.responseTimeMs == null && !request.interrupted;
}

function elapsed(request: ProxySessionRequest) {
  return formatResponseTime(Math.max(0, Date.now() - request.startedAt * 1_000));
}

export function RequestStatus({ request, t, showReason }: RequestProps & { showReason?: boolean }) {
  const code = request.statusCode;
  if (code == null) {
    return <span className={styles.muted}>{pending(request) ? t("providers.proxy.sessionsRequestPending") : "—"}</span>;
  }
  const tone = code >= 400 ? styles.error : code >= 300 ? styles.warning : styles.success;
  const label = [code, request.statusText].filter(Boolean).join(" ");
  return <span className={styles.status + " " + tone} title={label}>{showReason ? label : code}</span>;
}

export function RequestReasoning({ request, t }: RequestProps) {
  const effort = request.reasoningEffort;
  if (!effort) return <span className={styles.muted}>{t("providers.proxy.sessionsRequestUnknown")}</span>;
  return effort === "ultra" ? t("providers.reasoning.ultra") : effort;
}

export function FirstResponseTime({ request, t }: RequestProps) {
  if (request.firstResponseTimeMs != null) return formatResponseTime(request.firstResponseTimeMs);
  if (!pending(request)) return <span className={styles.muted}>—</span>;
  return <span className={styles.pending}>
    {t("providers.proxy.sessionsRequestAwaitingFirstResponse", { time: elapsed(request) })}
  </span>;
}

export function FirstTokenTime({ request, t }: RequestProps) {
  const value = request.firstTokenTimeMs;
  if (value != null) return <span title={`${value} ms`}>{formatResponseTime(value, 2)}</span>;
  if (pending(request)) return <span className={styles.pending}>{t("providers.proxy.sessionsRequestPending")}</span>;
  return <span className={styles.muted}>—</span>;
}

export function ResponseTime({ request, t }: RequestProps) {
  if (request.interrupted) {
    return <span className={styles.muted}>{t("providers.proxy.sessionsRequestInterrupted")}</span>;
  }
  if (request.responseTimeMs != null) return formatResponseTime(request.responseTimeMs);
  return <span className={styles.pending}>
    {t("providers.proxy.sessionsRequestInProgress", { time: elapsed(request) })}
  </span>;
}
