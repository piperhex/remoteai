import { useState } from "react";
import type { MenuProps } from "antd";
import { FileSliders, MessageSquareText, Play, RotateCcw, Trash2 } from "lucide-react";
import { ChatGptMenu } from "../../../../../shared/accounts/ChatGptMenu";
import { isDesktopApp } from "../../api/backend";
import { LOCAL_DOWNLOAD_OWNER } from "../../downloads/localGitDownloads";
import type { Translate } from "../../i18n";
import { CloudRecycleBin } from "../CloudRecycleBin";
import { CODEX_CUSTOMIZATION_ITEMS, type DashboardPage } from "./DashboardNavigation";
import { useCodexConfigRepairItem } from "./useCodexConfigRepairItem";

interface AccountToolsProps {
  t: Translate;
  onPageChange: (page: DashboardPage) => void;
  notify: (message: string) => void;
  sidebarNavigation: boolean;
  integrationOnly: boolean;
  operation: "start" | "restart" | null;
  onStart: () => void;
  onRestart: () => void;
  proxyRunning: boolean;
  proxyBusy: boolean;
  authenticated: boolean;
}

function processActions({ integrationOnly, operation, t, onStart, onRestart }: AccountToolsProps) {
  if (integrationOnly) return [];
  return [
    {
      key: "start", icon: <Play className={operation === "start" ? "spin" : undefined} size={15} />,
      label: t("actions.startChatGpt"), disabled: operation !== null, onClick: onStart,
    },
    {
      key: "restart", icon: <RotateCcw className={operation === "restart" ? "spin" : undefined} size={15} />,
      label: t("actions.restartChatGpt"), disabled: operation !== null, onClick: onRestart,
    },
  ];
}

export function AccountTools(props: AccountToolsProps) {
  const { t, onPageChange, integrationOnly, notify, proxyBusy, proxyRunning, authenticated } = props;
  const [recycleBinOpen, setRecycleBinOpen] = useState(false);
  const repair = useCodexConfigRepairItem({ disabled: proxyBusy, notify, t });
  const tools: MenuProps["items"] = [
    {
      key: "systemPrompts", icon: <MessageSquareText size={15} />, label: t("nav.systemPrompts"),
      onClick: () => onPageChange("systemPrompts"),
    },
  ];
  if (props.sidebarNavigation) {
    for (const { page, icon: Icon, labelKey } of CODEX_CUSTOMIZATION_ITEMS) {
      tools.push({ key: page, icon: <Icon size={15} />, label: t(labelKey), onClick: () => onPageChange(page) });
    }
  }
  if (!integrationOnly) {
    if (proxyRunning) tools.push({
      key: "recycleBin", icon: <Trash2 size={15} />, label: t("providers.proxy.recycleBin"),
      disabled: !authenticated, title: authenticated ? undefined : t("providers.proxy.recycleBinLoginRequired"),
      onClick: () => setRecycleBinOpen(true),
    });
    tools.push({
      key: "codexConfig", icon: <FileSliders size={15} />, label: t("nav.codexConfig"),
      onClick: () => onPageChange("codexConfig"),
    }, repair);
  }

  return <>
    <ChatGptMenu className="refresh-all proxy-topbar-action chatgpt-menu-button"
      owner={integrationOnly ? undefined : LOCAL_DOWNLOAD_OWNER}
      buildArch={isDesktopApp ? import.meta.env.TAURI_ENV_ARCH : undefined}
      notify={notify} actions={processActions(props)} tools={tools} />
    {recycleBinOpen && authenticated && proxyRunning && (
      <CloudRecycleBin t={t} onClose={() => setRecycleBinOpen(false)} />
    )}
  </>;
}
