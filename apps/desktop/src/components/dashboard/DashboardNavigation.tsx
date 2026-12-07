import {
  BarChart3,
  Compass,
  Download,
  FolderOpen,
  PackageOpen,
  Palette,
  SquareTerminal,
  Settings,
  ShieldCheck,
  UserRound,
  MessagesSquare,
  Globe,
  type LucideIcon,
} from "lucide-react";
import type { Translate, TranslationKey } from "../../i18n";
import { discoveryTools, isDiscoveryTool, type DiscoveryTool } from "../../pages/discovery/tools";
import styles from "./DashboardNavigation.module.less";
import { DownloadNavigationIcon } from "../../downloads/DownloadNavigationIcon";
import { LoungeIcon } from "../../../../../shared/lounge/LoungeIcon";
import { displayText } from "../../../../../shared/localization/messages";
import { marketText } from "../../../../../shared/provider-market/i18n";
import { guiLanguage } from "../../../../../shared/localization/uiText";

export type DashboardPage =
  | "accounts"
  | "providers"
  | "codexGui"
  | "tokens"
  | "dreamSkin"
  | "skills"
  | "discovery"
  | DiscoveryTool
  | "sessions"
  | "systemPrompts"
  | "settings"
  | "codexConfig"
  | "downloads"
  | "lounge"
  | "browser"
  | "totp"
  | "claudeCode";

export type AccountManagementPage = "accounts" | "providers" | "claudeCode";

export function isAccountManagementPage(page: DashboardPage): page is AccountManagementPage {
  return page === "accounts" || page === "providers" || page === "claudeCode";
}

interface DashboardNavigationProps {
  collapsed?: boolean;
  downloadOwner?: string;
  loungeUnread?: number;
  loungeAvailable?: boolean;
  onPageChange: (page: DashboardPage) => void;
  page: DashboardPage;
  pinned?: readonly DiscoveryTool[];
  t: Translate;
  variant?: "top" | "sidebar" | "toolbox";
}

type NavigationItem = { page: DashboardPage; icon: LucideIcon } & ({ label: string } | { labelKey: TranslationKey });

const BROWSER_ITEM = { page: "browser", icon: Globe,
  get label() { return marketText(guiLanguage())('market.browserNavigation'); } } as const;

const NAVIGATION_ITEMS = [
  { page: "codexGui", icon: SquareTerminal, labelKey: "nav.codexGui" },
  BROWSER_ITEM,
  { page: "accounts", icon: UserRound, labelKey: "nav.accounts" },
  { page: "sessions", icon: FolderOpen, labelKey: "nav.sessions" },
] as const;

const DISCOVERY_ITEM = { page: "discovery", icon: Compass,
  get label() { return displayText("client.discovery.title"); } } as const;
const DOWNLOADS_ITEM = { page: "downloads", icon: Download, labelKey: "downloads.title" } as const;
const LOUNGE_ITEM = { page: "lounge", icon: MessagesSquare,
  get label() { return displayText('client.lounge.title'); } } as const;

const TOTP_ITEM = { page: "totp", icon: ShieldCheck, labelKey: "totp.action" } as const;

const TOOLBOX_NAVIGATION_ITEMS = [
  { page: "tokens", icon: BarChart3, labelKey: "nav.tokenUsage" },
  { page: "dreamSkin", icon: Palette, labelKey: "nav.dreamSkin" },
  { page: "skills", icon: PackageOpen, labelKey: "nav.skills" },
] as const;

export function isToolboxPage(page: DashboardPage) {
  return page === "codexConfig" || page === "systemPrompts" || page === "discovery" || isDiscoveryTool(page)
    || page === "downloads" || page === "lounge" || page === "totp"
    || TOOLBOX_NAVIGATION_ITEMS.some((item) => item.page === page);
}

export function DashboardNavigation({
  collapsed = false,
  downloadOwner,
  loungeUnread,
  loungeAvailable = false,
  onPageChange,
  page,
  pinned = [],
  t,
  variant = "top",
}: DashboardNavigationProps) {
  const navigationButton = (item: NavigationItem) => {
    const Icon = item.icon;
    const label = "label" in item ? item.label : t(item.labelKey);
    const accountsActive = isAccountManagementPage(page) && item.page === "accounts";
    const withinDiscovery = item.page === "discovery" && isDiscoveryTool(page) && !pinned.includes(page);
    const selected = page === item.page || accountsActive || withinDiscovery;
    return (
      <button key={item.page} type="button" className={selected ? "selected" : ""}
        aria-current={withinDiscovery ? "location" : selected ? "page" : undefined}
        aria-label={collapsed || item.page === "downloads" || item.page === "lounge" ? label : undefined}
        title={label}
        onClick={() => onPageChange(accountsActive ? page : item.page)}>
        {item.page === "downloads" && <DownloadNavigationIcon owner={downloadOwner} />}
        {item.page === "lounge" && <LoungeIcon unread={loungeUnread} />}
        {item.page !== "downloads" && item.page !== "lounge" && <Icon size={19} />}
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      </button>
    );
  };
  return (
    <nav className={`${variant}-tabs${variant === "sidebar" ? ` ${styles.scroll}` : ""}`}
      aria-label={t("nav.aria")}
      data-tauri-drag-region={variant === "sidebar" ? true : undefined}>
      {variant !== "toolbox" && NAVIGATION_ITEMS.map(navigationButton)}
      {variant !== "top" && TOOLBOX_NAVIGATION_ITEMS
        .filter((item) => variant === "toolbox" || (item.page !== "skills" && item.page !== "dreamSkin"))
        .map(navigationButton)}
      {variant !== "top" && navigationButton(DISCOVERY_ITEM)}
      {variant === "sidebar" && discoveryTools.filter(tool => pinned.includes(tool.page))
        .map(tool => navigationButton({ page: tool.page, icon: tool.icon, label: tool.label(t) }))}
      {variant === "toolbox" && loungeAvailable && navigationButton(LOUNGE_ITEM)}
      {variant === "toolbox" && navigationButton(DOWNLOADS_ITEM)}
      {variant === "toolbox" && navigationButton(TOTP_ITEM)}
      {variant === "sidebar" && (
        <div className="sidebar-nav-tools" data-tauri-drag-region>
          {loungeAvailable && navigationButton(LOUNGE_ITEM)}
          {navigationButton(DOWNLOADS_ITEM)}
          {navigationButton(TOTP_ITEM)}
          {navigationButton({ page: "settings", icon: Settings, labelKey: "nav.settings" })}
        </div>
      )}
    </nav>
  );
}
