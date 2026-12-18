import { useEffect, useMemo, useState } from "react";
import { Empty } from "antd";
import { uiText } from "../../../../shared/localization/uiText";
import { CodexConfigEditor } from "../../../../shared/codex-config/CodexConfigEditor";
import { CodexHomeScope, CodexHomeSelect, useSelectedCodexHome } from "../components/CodexHomeScope";
import { hasLocalBackend } from "../api/backend";
import { localCodexConfig } from "../api/codexConfig";

export const CODEX_CONFIG_TOPBAR_ID = "codex-config-topbar-controls";

export function CodexConfigPage({ active, homeKey = "" }: { active: boolean; homeKey?: string }) {
  if (!hasLocalBackend) {
    return <Empty description={uiText("client.configEditor.openConfigurationInTheRemoteAiDesktopApp")} />;
  }
  return <CodexHomeScope active={active}>
    <CodexConfigContent active={active} key={homeKey} />
  </CodexHomeScope>;
}

function CodexConfigContent({ active }: { active: boolean }) {
  const homeId = useSelectedCodexHome();
  const client = useMemo(() => localCodexConfig(homeId), [homeId]);
  const [topbar, setTopbar] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setTopbar(active ? document.getElementById(CODEX_CONFIG_TOPBAR_ID) : null);
  }, [active]);

  return <CodexConfigEditor client={client} active={active} dashboard={{
    topbar, directory: disabled => <CodexHomeSelect disabled={disabled} showLabel={false} />,
  }} />;
}
