import { useId, useRef, useState, type ReactNode } from "react";
import { Popover } from "antd";
import { ChevronDown, BriefcaseBusiness, MessageSquareText } from "lucide-react";
import type { Translate } from "../../i18n";
import { DashboardNavigation, isToolboxPage, type DashboardPage } from "./DashboardNavigation";
import styles from "./AccountToolbox.module.less";

interface AccountToolboxProps {
  children?: ReactNode;
  navigation?: { page: DashboardPage; onPageChange: (page: DashboardPage) => void;
    downloadOwner?: string; loungeUnread?: number; mailUnread?: number; webhookPending?: number;
    loungeAvailable?: boolean };
  onSystemPrompts?: () => void;
  t: Translate;
}

export function AccountToolbox({ children, navigation, onSystemPrompts, t }: AccountToolboxProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const selected = navigation && isToolboxPage(navigation.page);

  return (
    <Popover open={open} onOpenChange={setOpen} placement="bottomRight" arrow={false}
      trigger="click"
      styles={{ root: { maxWidth: 400 }, body: { padding: 0, overflow: "hidden" } }}
      content={(
        <div id={panelId} className={styles.actions} role="group" aria-label={t("actions.toolbox")}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            triggerRef.current?.focus();
            setOpen(false);
          }}>
          {navigation && <DashboardNavigation page={navigation.page} t={t} variant="toolbox"
            downloadOwner={navigation.downloadOwner}
            loungeUnread={navigation.loungeUnread}
            mailUnread={navigation.mailUnread} webhookPending={navigation.webhookPending}
            loungeAvailable={navigation.loungeAvailable}
            onPageChange={(page) => {
              navigation.onPageChange(page);
              setOpen(false);
            }} />}
          {onSystemPrompts && <button type="button" className="refresh-all"
            onClick={() => { setOpen(false); onSystemPrompts(); }}>
            <MessageSquareText size={15} /><span>{t("nav.systemPrompts")}</span>
          </button>}
          {children}
        </div>
      )}>
      <button ref={triggerRef} type="button"
        className={`refresh-all ${styles.trigger}${selected ? ` ${styles.selected}` : ""}`}
        aria-expanded={open} aria-controls={open ? panelId : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}>
        <BriefcaseBusiness size={15} aria-hidden="true" />
        <span>{t("actions.toolbox")}</span>
        <ChevronDown size={14} className={open ? styles.expanded : undefined} aria-hidden="true" />
      </button>
    </Popover>
  );
}
