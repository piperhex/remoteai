import { expect, it } from "vitest";
import { groupVisibleTurns } from "./messageErrorGroups";
import { CONTINUE_MESSAGE } from "../../../../../shared/conversation/continuation";
import type { Turn } from "../../../../../shared/conversation/types";

const error = { message: "HTTP 502", additionalDetails: "upstream timed out" };
const failed = (id: string, items: Turn["items"] = []): Turn => ({ id, status: "failed", items, error });
const groups = (turns: Turn[]) => groupVisibleTurns(turns.map((turn, index) => ({
  turn, items: turn.items, followsInterruption: index > 0,
})));

it("folds continuation retries at the last failure and retains their original turns", () => {
  const continued = [{ id: "continue", type: "userMessage", content: [{ type: "text", text: CONTINUE_MESSAGE }] }];
  const result = groups([failed("first"), failed("second", continued), failed("last", continued)]);
  expect(result.slice(0, 2).map(entry => entry.groups)).toEqual([[], []]);
  expect(result[2].groups).toMatchObject([{ key: 'first:error:0', error: { id: 'last:error:0' },
    earlier: [{ turn: { id: 'first' } }, { turn: { id: 'second' } }] }]);
});

it("keeps failures separated by real work or a new user message in place", () => {
  for (const middle of [
    failed("middle", [{ id: "command", type: "commandExecution", command: "pwd" }]),
    failed("middle", [{ id: "question", type: "userMessage", text: "检查另一个项目" }]),
  ]) {
    const result = groups([failed("first"), middle, failed("last")]);
    expect(result[0].groups).toHaveLength(1);
    expect(result[0].groups[0]).not.toHaveProperty("earlier");
  }
});

it("folds mixed errors without changing persisted retry records", () => {
  const turn = { ...failed("turn"), requestErrors: [true, true, false].map((willRetry, index) => ({
    id: `error-${index}`, afterItemId: null, itemCount: 0, willRetry, error,
  })) };
  expect(groups([turn])[0].groups).toMatchObject([
    { type: "error", key: "error-0", error: { id: "error-2", willRetry: false },
      earlier: [{ record: { id: "error-0" } }, { record: { id: "error-1" } }] },
  ]);
  expect(turn.requestErrors).toHaveLength(3);
});
