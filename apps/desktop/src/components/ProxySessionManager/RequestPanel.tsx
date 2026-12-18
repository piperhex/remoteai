import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Alert, Button, Empty, Spin, Tooltip, theme } from "antd";
import { Network, RefreshCw, X } from "lucide-react";
import type { Translate } from "../../i18n";
import type { ProxySession } from "../../types";
import { RequestInspector } from "./RequestInspector";
import { RequestTable } from "./RequestTable";
import { formatTokens, shortSessionId } from "./sessionCells";
import { useRequestDetails } from "./useRequestDetails";
import styles from "./requests.module.less";

interface Props {
  session: ProxySession;
  onClose: () => void;
  t: Translate;
}

function hasOpenOverlay() {
  const overlays = document.querySelectorAll('[role="dialog"], .ant-image-preview-wrap, .ant-dropdown');
  return Array.from(overlays).some((node) =>
    node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden");
}

export function RequestPanel({ session, onClose, t }: Props) {
  const { token } = theme.useToken();
  const { requestDetails, detailsLoading, detailsError, refresh } = useRequestDetails(session.id, t);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selected = requestDetails.find(({ id }) => id === selectedId);
  const inspecting = !!selected;
  const panel = useRef<HTMLElement>(null);
  const title = t("providers.proxy.sessionsRequestDetailsTitle", {
    conversation: session.title || shortSessionId(session.id),
  });
  const closeRequest = useCallback(() => {
    setSelectedId(null);
    panel.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]')?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (hasOpenOverlay()) return;
      if (inspecting) closeRequest();
      else onClose();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [inspecting, closeRequest, onClose]);

  return (
    <aside className={styles.panel} ref={panel} aria-label={title} style={{
      fontSize: token.fontSize,
      "--request-bg": token.colorBgContainer,
      "--request-success": token.colorSuccess,
      "--request-error": token.colorErrorText,
      "--request-warning": token.colorWarningText,
    } as CSSProperties}>
      <header className={styles.toolbar}>
        <Network size="1.25em" aria-hidden />
        <strong title={title}>{title}</strong>
        <Button type="text" size="small" icon={<RefreshCw size="1.15em" />}
          aria-label={t("providers.proxy.sessionsRefresh")} loading={detailsLoading}
          onClick={() => void refresh(true)} />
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
        {selected && <RequestInspector request={selected} onClose={closeRequest} t={t} />}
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
