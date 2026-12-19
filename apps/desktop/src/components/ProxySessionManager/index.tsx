import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Table } from "antd";
import { RefreshCw, Trash2 } from "lucide-react";
import { uiText } from "../../../../../shared/localization/uiText";
import { useViewActive } from "../../../../../shared/RetainedView";
import { loadProxySessions } from "../../api/backend";
import type { Translate } from "../../i18n";
import type { ProxySession } from "../../types";
import { RequestPanel } from "./RequestPanel";
import { SessionColumnSettings } from "./SessionColumnSettings";
import { useSessionColumns } from "./useSessionColumns";
import { useSessionRows } from "./useSessionRows";
import styles from "./index.module.less";

const SESSION_DEFAULT_PAGE_SIZE = 10;
const SESSION_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const SESSION_TABLE_SCROLL_X = 1_260;

export function ProxySessionManager({ t, onOpenCleanup }: { t: Translate; onOpenCleanup?: () => void }) {
  const active = useViewActive();
  const { rows: sessions, loading, error, refresh } = useSessionRows(
    loadProxySessions, t("providers.proxy.sessionsLoadError"),
  );
  const sortedSessions = useMemo(() => [...sessions].sort(
    (left, right) => right.lastSeenAt - left.lastSeenAt || left.id.localeCompare(right.id),
  ), [sessions]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const previousSession = useRef<string | null>(null);
  const selected = sortedSessions.find((session) => session.id === sessionId);
  const openDetails = useCallback((session: ProxySession) => setSessionId(session.id), []);
  const closeDetails = useCallback(() => setSessionId(null), []);
  useLayoutEffect(() => {
    const lastId = previousSession.current;
    previousSession.current = sessionId;
    if (sessionId || !lastId || !workspace.current) return;
    // The table replaces its activity buttons when the user's columns are restored.
    const buttons = workspace.current.querySelectorAll<HTMLButtonElement>("button[data-session-id]");
    Array.from(buttons).find((button) => button.dataset.sessionId === lastId)?.focus({ preventScroll: true });
  }, [sessionId]);
  const columns = useSessionColumns(t, openDetails, !!selected);
  return (
    <section className={styles.page} aria-label={t("providers.proxy.sessionsTitle")}>
      <div className={styles.tableHeading}>
        <p className={styles.description}>{t("providers.proxy.sessionsDescription")}</p>
        <div className={styles.tableActions}>
          {onOpenCleanup && <Button type="link" size="small" icon={<Trash2 size="1.1em" />}
            onClick={onOpenCleanup}>{uiText("client.cleanup.title")}</Button>}
          {active && !selected && <SessionColumnSettings settings={columns} t={t} />}
          <Button size="small" icon={<RefreshCw size={14} />} loading={loading}
            onClick={refresh}>{t("providers.proxy.sessionsRefresh")}</Button>
        </div>
      </div>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <div className={styles.workspace} data-split={!!selected} ref={workspace}>
        <Table<ProxySession> className={styles.sessionTable} rowKey="id" size="small"
          loading={loading} columns={columns.visibleColumns}
          dataSource={sortedSessions} tableLayout={selected ? "fixed" : undefined}
          rowClassName={(session) => session.id === selected?.id ? styles.selectedSession : ""}
          onRow={selected ? (session) => ({ onClick: () => openDetails(session) }) : undefined}
          pagination={{ defaultPageSize: SESSION_DEFAULT_PAGE_SIZE, pageSizeOptions: SESSION_PAGE_SIZE_OPTIONS,
            simple: !!selected, showSizeChanger: !selected, size: "small" }}
          onChange={columns.handleTableChange} locale={{ emptyText: t("providers.proxy.sessionsEmpty") }}
          scroll={{ x: selected ? undefined : SESSION_TABLE_SCROLL_X, y: "100%" }} />
        {selected && <RequestPanel key={selected.id} session={selected} onClose={closeDetails} t={t} />}
      </div>
    </section>
  );
}
