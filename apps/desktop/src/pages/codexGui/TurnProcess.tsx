import { uiText } from "../../../../../shared/localization/uiText";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Item, Turn } from "../../../../../shared/conversation/types";
import { TurnDuration } from "./TurnDuration";
import { WorkItems } from "./WorkItems";
import { DeferredProcessDetails } from "../../../../../shared/chat/DeferredProcessDetails";
import { processActivityCount } from "../../../../../shared/conversation/processDetails";
import styles from "../../../../../shared/conversation/styles.module.less";

export { hasVisibleProcessContent } from "../../../../../shared/chat/processContent";

export function TurnProcess({ turn, items, running, active, timed }: {
  turn: Turn; items: Item[]; running: boolean; active: boolean; timed: boolean;
}) {
  const automaticOpen = running || turn.status === "interrupted" || turn.status === "failed";
  const [state, setState] = useState({ automaticOpen, open: automaticOpen, inspected: false });
  if (state.automaticOpen !== automaticOpen) {
    // Only automatically opened work collapses on completion; preserve the reader's explicit choice.
    setState({ ...state, automaticOpen, open: state.inspected ? state.open : automaticOpen });
  }
  return <details className={styles.workGroup} open={state.open} onToggle={(event) => {
    if (event.target !== event.currentTarget) {
      // Inspecting a nested command also counts as choosing to keep this process visible.
      if ((event.target as HTMLDetailsElement).open) setState((current) => ({ ...current, inspected: true }));
      return;
    }
    if (event.currentTarget.open === state.open) return;
    setState({ automaticOpen, open: event.currentTarget.open, inspected: true });
  }}>
    <summary data-history-anchor data-reading-id={`process:${turn.id}:${items[0].id}`}
      aria-label={uiText("client.workspaceActions.progressActivities", {
      value1: processActivityCount(items),
    })}>
      {timed ? <TurnDuration turn={turn} running={running} active={active} fallback={uiText("client.chat.activity")} inline />
        : <span>{uiText("client.chat.activity")}</span>}
      <ChevronRight size={14} aria-hidden="true" />
    </summary>
    {state.open && <DeferredProcessDetails items={items} active={active}>
      {loaded => <WorkItems items={loaded} startedAt={turn.startedAt} running={running} />}
    </DeferredProcessDetails>}
  </details>;
}
