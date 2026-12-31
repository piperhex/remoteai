import { uiText } from "../../../../../shared/localization/uiText";
import { CircleAlert, ChevronDown } from "lucide-react";
import type { Turn } from "../../../../../shared/conversation/types";
import { isModelCapacityError, modelUnavailableForAccount, proxyRequestInterrupted, requestErrorDetails }
  from "../../../../../shared/conversation/requestError";
import { CapacityErrorNotice, type CapacityRetryControl } from "../../../../../shared/conversation/CapacityErrorNotice";
import { DeferredDetails } from "./DeferredDetails";
import { errorTime, requestErrorActions, requestErrorLabel, type TurnRequestError }
  from "../../../../../shared/conversation/turnRequestErrors";
import { StreamRetryButton } from "../../../../../shared/conversation/StreamRetryButton";
import { TurnRetryButton } from "./TurnRetryButton";
import styles from "../../../../../shared/conversation/RequestErrorNotice.module.less";

export function RequestErrorNotice({ turn, record, historical = false, retry, onCancelRetry }: {
  turn: Turn; record: TurnRequestError; historical?: boolean;
} & CapacityRetryControl) {
  const { error } = record;
  const { retry: canRetry, stream } = historical ? {} : requestErrorActions(turn, record);
  const action = canRetry ? <TurnRetryButton turnId={turn.id} /> : null;
  const time = errorTime(record);
  if (isModelCapacityError(error)) return <CapacityErrorNotice retry={retry} onCancelRetry={onCancelRetry}
    time={time} action={action} stream={stream} />;
  const details = error ? requestErrorDetails(error) : "";
  const message = uiText(requestErrorLabel(turn, record));
  const interrupted = proxyRequestInterrupted(error);
  const unavailable = modelUnavailableForAccount(error);
  if (!details) return <div className={styles.notice} data-request-error={record.id}>
    <span role="status">{message}</span>{time && <time>{time}</time>}{action}{stream && <StreamRetryButton {...stream} />}
  </div>;
  return <div className={styles.notice} data-request-error={record.id} data-interrupted={interrupted || undefined}
    data-model-unavailable={unavailable || undefined}>
    <DeferredDetails className={styles.errorRow} summary={
      <summary className={styles.summary} aria-label={uiText("client.chat.viewErrorDetails")}>
        <CircleAlert size={15} aria-hidden="true" />
        <span className={styles.preview} role="status">{message}</span>
        {time && <time>{time}</time>}
        <ChevronDown className={styles.toggle} size={15} aria-hidden="true" />
      </summary>}>
      {() => <div className={styles.details}>
        {message !== details && !interrupted && !unavailable && <div>{message}</div>}
        <pre>{details}</pre>
      </div>}
    </DeferredDetails>{action}{stream && <StreamRetryButton {...stream} />}
  </div>;
}
