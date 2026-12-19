import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Alert, Button, Empty, Spin, Tooltip, theme } from "antd";
import { Network, RefreshCw, X } from "lucide-react";
import { useViewActive } from "../../../../../shared/RetainedView";
import type { Translate } from "../../i18n";
import type { ProxySession } from "../../types";
import { RequestInspector } from "./RequestInspector";
import { RequestTable } from "./RequestTable";
import { canUseRequestShortcut } from "./requestShortcuts";
import { formatTokens, shortSessionId } from "./sessionCells";
import { useRequestDetails } from "./useRequestDetails";
import styles from "./requests.module.less";

interface Props {
  session: ProxySession;
  onClose: () => void;
  t: Translate;
}

export function RequestPanel({ session, onClose, t }: Props) {
  const { token } = theme.useToken();
  const active = useViewActive();
  const { rows: requestDetails, loading: detailsLoading, error: detailsError, refresh } = useRequestDetails(session, t);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selected = requestDetails.find(({ id }) => id === selectedId);
  const inspecting = !!selected;
  const title = t("providers.proxy.sessionsRequestDetailsTitle", {
    conversation: session.title || shortSessionId(session.id),
  });
  const closeRequest = useCallback(() => setSelectedId(null), []);

  useEffect(() => {
    if (!active) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !canUseRequestShortcut(event)) return;
      if (inspecting) closeRequest();
      else onClose();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [active, inspecting, closeRequest, onClose]);

  return (
    <aside className={styles.panel} aria-label={title} style={{
      fontSize: token.fontSize,
      "--request-bg": token.colorBgContainer,
      "--request-success": token.colorSuccess,
      "--request-error": token.colorErrorText,
      "--request-warning": token.colorWarningText,
      "--request-info": token.colorInfoText,
    } as CSSProperties}>
      <header className={styles.toolbar}>
        <Network size="1.25em" aria-hidden />
        <strong title={title}>{title}</strong>
        <Button type="text" size="small" icon={<RefreshCw size="1.15em" />}
          aria-label={t("providers.proxy.sessionsRefresh")} loading={detailsLoading}
          onClick={refresh} />
        <Button type="text" size="small" icon={<X size="1.35em" />}
          aria-label={t("providers.proxy.sessionsRequestClosePanel")} onClick={onClose} />
      </header>
      {detailsError && <Alert type="error" showIcon message={detailsError} />}
      <div className={styles.body} data-inspecting={inspecting}>
        {requestDetails.length > 0
          ? <RequestTable requests={requestDetails} selectedId={selected?.id} onSelect={setSelectedId} t={t} />
          : <div className={styles.empty}>
            {detailsLoading ? <Spin size="small" /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t("providers.proxy.sessionsRequestDetailsEmpty")} />}
          </div>}
        {selected && <RequestInspector sessionId={session.id} request={selected} onClose={closeRequest} t={t} />}
      </div>
      <footer className={styles.footer}>
        <Tooltip title={t("providers.proxy.sessionsRequestDetailsDescription", { count: session.requestCount })}
          styles={{ root: { maxWidth: 400 } }}>
          <span>{t("providers.proxy.sessionsRequests", { count: session.requestCount })}</span>
        </Tooltip>
        <span>{t("providers.proxy.sessionsTokens")} <b>{formatTokens(session.totalTokens)}</b></span>
      </footer>
    </aside>
  );
}
