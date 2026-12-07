import { useState, type ReactNode } from "react";
import { Dropdown } from "antd";
import { Check, Search } from "lucide-react";
import { discoveryTools, isDiscoveryTool } from "../../pages/discovery/tools";
import type { DiscoveryPins } from "../../pages/discovery/useDiscoveryPins";
import { WindowControls } from "../WindowControls";
import type { NavigationStyle } from "../../hooks/useNavigationStyle";
import type { Translate } from "../../i18n";
import type { DashboardMenuItems } from "./dashboardMenuItems";

interface DashboardTopbarProps {
  menuItems: DashboardMenuItems;
  pins: DiscoveryPins;
  nativeWindowControls: boolean;
  navigationStyle: NavigationStyle;
  onMenuAction: (action: string) => void;
  onSearch: () => void;
  onWindowError: (message: string) => void;
  sidebarToggle?: ReactNode;
  t: Translate;
  tools: ReactNode;
}

const MENU_GROUPS = ["file", "view", "navigate", "tools", "cloud", "help"] as const;

export function DashboardTopbar(props: DashboardTopbarProps) {
  const { menuItems, nativeWindowControls, navigationStyle, onMenuAction, onSearch, onWindowError, t, tools } = props;
  const [viewOpen, setViewOpen] = useState(false);
  const viewItems = [...(menuItems.view ?? []), {
    key: 'sidebar-tools', label: t('discovery.sidebarTools'),
    children: discoveryTools.map(tool => {
      const checked = props.pins.pinned.includes(tool.page);
      return { key: tool.page, label: tool.label(t), role: 'menuitemcheckbox', 'aria-checked': checked,
        icon: <Check size={15} aria-hidden="true" style={{ visibility: checked ? 'visible' : 'hidden' }} /> };
    }),
  }];
  const searchLabel = `${t("menuSearch.label")} (${t("menuSearch.shortcut")})`;
  return (
    <header className={`window-titlebar${nativeWindowControls ? "" : " window-titlebar-content"}`}>
      <nav className="window-menu-bar" aria-label={t("windowMenu.aria")}>
        {props.sidebarToggle}
        {MENU_GROUPS.map((group) => (
          <Dropdown key={group} trigger={["click"]} placement="bottomLeft"
            {...(group === "view" && { open: viewOpen, onOpenChange: setViewOpen })}
            overlayClassName="window-menu-dropdown" menu={{
              rootClassName: "window-menu-popup",
              items: group === "view" ? viewItems : menuItems[group],
              selectable: group === "view", multiple: group === "view",
              selectedKeys: group === "view" ? [`navigation-style-${navigationStyle}`] : undefined,
              onClick: ({ key }) => {
                if (group === "view" && isDiscoveryTool(key)) return props.pins.toggle(key);
                setViewOpen(false);
                onMenuAction(key);
              },
            }}>
            <button type="button" className="window-menu-trigger">{t(`windowMenu.${group}`)}</button>
          </Dropdown>
        ))}
        <button type="button" className="window-menu-search-trigger" aria-label={searchLabel}
          title={searchLabel} onClick={onSearch}><Search size={14} /></button>
      </nav>
      <div className="window-titlebar-drag-region" data-tauri-drag-region={nativeWindowControls || undefined} />
      <div className="window-titlebar-tools">{tools}</div>
      {nativeWindowControls && <WindowControls onError={onWindowError} t={t} />}
    </header>
  );
}
