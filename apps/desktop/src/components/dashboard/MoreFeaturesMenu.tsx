import { useId, useRef, useState } from "react";
import { Popover } from "antd";
import { ChevronDown, BriefcaseBusiness } from "lucide-react";
import { DashboardNavigation, isToolboxPage, type DashboardNavigationProps } from "./DashboardNavigation";
import styles from "./MoreFeaturesMenu.module.less";

export function MoreFeaturesMenu(props: DashboardNavigationProps) {
  const { page, t } = props;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const selected = isToolboxPage(page);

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
          <DashboardNavigation {...props} variant="toolbox" onPageChange={(nextPage) => {
            setOpen(false);
            props.onPageChange(nextPage);
          }} />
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
