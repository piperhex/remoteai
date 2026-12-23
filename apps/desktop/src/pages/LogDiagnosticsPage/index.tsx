import { Button, Segmented } from "antd";
import { FileDown } from "lucide-react";
import { useViewActive } from "../../../../../shared/RetainedView";
import { ProxySessionManager } from "../../components/ProxySessionManager";
import type { Language, Translate } from "../../i18n";
import { ErrorLogsPage } from "../ErrorLogsPage";
import styles from "./index.module.less";

export type LogDiagnosticsTab = "errorLogs" | "proxySessions";

interface LogDiagnosticsPageProps {
  activeTab: LogDiagnosticsTab;
  language: Language;
  onTabChange: (tab: LogDiagnosticsTab) => void;
  t: Translate;
  onOpenCleanup?: () => void;
  onExportLogs: () => void;
  exportingLogs: boolean;
}

export function LogDiagnosticsPage({ activeTab, language, onTabChange, t, onOpenCleanup,
  onExportLogs, exportingLogs }: LogDiagnosticsPageProps) {
  const active = useViewActive();
  const showErrors = activeTab === "errorLogs";
  return (
    <div className={styles.page} hidden={!active}>
      <div className={`topbar ${styles.header}`} data-tauri-drag-region>
        <Segmented<LogDiagnosticsTab> className={styles.switcher} size="large" shape="round"
          name="log-view" aria-label={t("logDiagnostics.title")} value={activeTab} onChange={onTabChange}
          options={[
            { value: "errorLogs", label: t("errorLogs.title") },
            { value: "proxySessions", label: t("nav.proxySessions") },
          ]} />
        {showErrors && <Button icon={<FileDown size={16} />} loading={exportingLogs} onClick={onExportLogs}>
          {t("settings.logs.export")}
        </Button>}
      </div>
      {showErrors ? <ErrorLogsPage language={language} t={t} />
        : <ProxySessionManager t={t} onOpenCleanup={onOpenCleanup} />}
    </div>
  );
}
