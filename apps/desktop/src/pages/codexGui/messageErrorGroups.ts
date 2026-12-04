import type { VisibleTurn } from "./messageWindow";
import { turnMessageGroups } from "./turnMessageGroups";

export function groupVisibleTurns(entries: VisibleTurn[]) {
  return entries.map(entry => ({ ...entry, groups: turnMessageGroups(entry.turn, {
    visibleItems: entry.items, followsInterruption: entry.followsInterruption,
  }) }));
}
