import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Segmented, Tooltip, type InputRef } from "antd";
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, ChevronUp, Search } from "lucide-react";
import { uiText } from "../../../../../shared/localization/uiText";
import { useViewActive } from "../../../../../shared/RetainedView";
import type { Translate } from "../../i18n";
import { searchRequestText } from "./requestDocument";
import { canUseRequestShortcut } from "./requestShortcuts";
import type { useRequestJson } from "./useRequestJson";
import styles from "./conversation.module.less";

export function useBodySearch(text: string) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState({ index: 0, revision: 0 });
  const matches = useMemo(() => searchRequestText(text, query), [text, query]);
  const index = cursor.index < matches.count ? cursor.index : 0;
  const change = (value: string) => {
    setQuery(value);
    setCursor({ index: 0, revision: 0 });
  };
  const move = (delta: number) => {
    if (!matches.count) return;
    setCursor(previous => ({
      index: (previous.index % matches.count + delta + matches.count) % matches.count,
      revision: previous.revision + 1,
    }));
  };
  return { matches, index, revision: cursor.revision, change, move };
}

type Props = {
  t: Translate;
  search: ReturnType<typeof useBodySearch>;
  mode: "json" | "text" | null;
  onMode: (mode: "json" | "text") => void;
  folding: ReturnType<typeof useRequestJson>;
  foldable: boolean;
};

type ToolProps = {
  label: string;
  icon: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
};

function Tool({ label, ...props }: ToolProps) {
  return <Tooltip title={label} styles={{ root: { maxWidth: 400 } }}>
    <Button type="text" size="small" aria-label={label} {...props} />
  </Tooltip>;
}

function BodyFind({ t, search }: Pick<Props, "t" | "search">) {
  const active = useViewActive();
  const input = useRef<InputRef>(null);
  const { matches: { query, count }, index, change, move } = search;
  const label = t("providers.proxy.sessionsRequestConversationSearch");
  useEffect(() => {
    if (!active) return;
    const handleFind = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f"
        || event.altKey || event.shiftKey || !canUseRequestShortcut(event)) return;
      event.preventDefault();
      input.current?.focus({ cursor: "all" });
    };
    window.addEventListener("keydown", handleFind);
    return () => window.removeEventListener("keydown", handleFind);
  }, [active]);
  const status = count
    ? t("providers.proxy.sessionsRequestSearchMatches", { current: index + 1, total: count })
    : t("providers.proxy.sessionsRequestNoMatch");
  return <div className={styles.find}>
    <Input ref={input} allowClear size="small" prefix={<Search size="1.1em" />} value={query}
      aria-label={label} placeholder={label} onChange={event => change(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          move(event.shiftKey ? -1 : 1);
        } else if (event.key === "Escape" && query) {
          event.stopPropagation();
          change("");
        }
      }} />
    {query && <>
      <span className={styles.count} role="status" aria-label={status} title={status}>
        {count ? index + 1 : 0} / {count}
      </span>
      <Tool label={t("providers.proxy.sessionsRequestPreviousMatch")} disabled={!count}
        onClick={() => move(-1)} icon={<ChevronUp size="1.25em" />} />
      <Tool label={t("providers.proxy.sessionsRequestNextMatch")} disabled={!count}
        onClick={() => move(1)} icon={<ChevronDown size="1.25em" />} />
    </>}
  </div>;
}

export function BodyTools({ t, search, mode, onMode, folding, foldable }: Props) {
  return <div className={styles.tools}>
    {mode && <div className={styles.format}>
      <Segmented<"json" | "text"> size="small" value={mode} onChange={onMode}
        aria-label={t("providers.proxy.sessionsRequestDisplayMode")} options={[
          { value: "json", label: t("providers.proxy.sessionsRequestJsonMode") },
          { value: "text", label: t("providers.proxy.sessionsRequestPlainMode") },
        ]} />
      {mode === "json" && foldable && <>
        <Tool label={uiText("client.projectBrowser.foldAll")} icon={<ChevronsDownUp size="1.2em" />}
          disabled={folding.busy} onClick={folding.fold} />
        <Tool label={uiText("client.projectBrowser.unfoldAll")} icon={<ChevronsUpDown size="1.2em" />}
          onClick={folding.unfold} />
      </>}
    </div>}
    <BodyFind search={search} t={t} />
  </div>;
}
