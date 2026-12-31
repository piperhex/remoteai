import { describe, expect, it } from "vitest";
import { conversation, reduceConversation, reduceEvent } from "../../../../../shared/conversation/events";
import { initialState } from "./preferences";
import type { GuiEvent, Thread } from "../../../../../shared/conversation/types";
import { requestErrorDetails } from "../../../../../shared/conversation/requestError";
import { guiLanguage, setGuiLanguage, uiText } from "../../../../../shared/localization/uiText";
import { turnMessageGroups } from "./turnMessageGroups";
import { requestErrorLabel, requestErrorPosition, visibleTurnRequestErrors }
  from "../../../../../shared/conversation/turnRequestErrors";

const thread: Thread = { id: "one", cwd: "", preview: "", updatedAt: 1,
  turns: [{ id: "first", status: "inProgress", items: [] }] };
const retry = (turnId = "first"): GuiEvent => ({ method: "error", params: { threadId: "one", turnId,
  willRetry: true, error: { message: "HTTP 502 Bad Gateway", additionalDetails: "upstream timed out" } } });

describe("request errors belong to their turn", () => {
  it("localizes stale drafts in both the notice and details across hosts and languages", () => {
    const key = "client.chat.modelUnavailableForAccount";
    const previous = guiLanguage();
    try {
      const translations = new Set<string>();
      for (const locale of ["zh", "en", "ru", "ja"] as const) {
        setGuiLanguage(locale);
        const expected = uiText(key, {}, locale);
        translations.add(expected);
        expect(expected).not.toContain("client.");
        for (const error of [
          { message: key },
          { message: "HTTP 400", additionalDetails: "error: " + key },
          { message: 'unexpected status 400: {"error":{"code":"model_unavailable_for_account"}}' },
        ]) {
          const record = { id: "stale", error, willRetry: false, afterItemId: null, itemCount: 0 };
          expect(requestErrorLabel({ id: "t", status: "failed", items: [] }, record))
            .toBe("client.composer.thisModelIsNoLongerAvailablePleaseChooseAnother");
          expect(requestErrorDetails(error)).toBe(expected);
        }
      }
      expect(translations.size).toBe(4);
      expect(requestErrorDetails({ message: "model_unavailable_for_account_example" }))
        .toBe("model_unavailable_for_account_example");
    } finally {
      setGuiLanguage(previous);
    }
  });

  it("shows an ambiguous proxy submission without suggesting a pending retry", () => {
    const error = { message: "HTTP 400", additionalDetails: "error: client.proxyWebSocket.interrupted" };
    expect(requestErrorDetails(error)).toBe(uiText("client.proxyWebSocket.unknownReason"));
    const record = { id: "proxy", error, willRetry: false, afterItemId: null, itemCount: 0 };
    expect(requestErrorLabel({ id: "first", status: "failed", items: [] }, record))
      .toBe("client.proxyWebSocket.interrupted");
  });

  it.each([
    ["service_restart", "client.proxyWebSocket.serviceRestart"],
    ["try_later", "client.proxyWebSocket.tryLater"],
    ["timeout", "client.proxyWebSocket.timeout"],
    ["connection_closed", "client.proxyWebSocket.connectionClosed"],
    ["invalid_reply", "client.proxyWebSocket.invalidReply"],
    ["Bearer private-value", "client.proxyWebSocket.unknownReason"],
    ["constructor", "client.proxyWebSocket.unknownReason"],
  ] as const)("explains a proxy interruption (%s) without echoing raw details", (reason, key) => {
    const envelope = JSON.stringify({ type: "error", status: 400, error: {
      message: "client.proxyWebSocket.interrupted", code: "upstream_disconnected", proxy_reason: reason,
      debug: "private-value",
    } });
    expect(requestErrorDetails({ message: envelope })).toBe(uiText(key));
    expect(requestErrorDetails({ message: "HTTP 400", additionalDetails: "error: " + envelope })).toBe(uiText(key));
  });

  it("does not infer a cause from an unrelated or incomplete error", () => {
    const message = "client.proxyWebSocket.interrupted";
    const raw = JSON.stringify({ error: { message, code: "other", proxy_reason: "service_restart" } });
    for (const text of [raw, raw.slice(0, -2), message + " ws_close_1012 Bearer private"]) {
      expect(requestErrorDetails({ message: text })).toBe(uiText("client.proxyWebSocket.unknownReason"));
    }
  });

  it("translates a saved interruption offline when the language changes", () => {
    const message = JSON.stringify({ error: {
      code: "upstream_disconnected", message: "client.proxyWebSocket.interrupted", proxy_reason: "service_restart",
    } });
    const previous = guiLanguage();
    const details = new Set<string>();
    try {
      for (const locale of ["zh", "en", "ru", "ja"] as const) {
        setGuiLanguage(locale);
        const text = requestErrorDetails({ message });
        expect(text).toBe(uiText("client.proxyWebSocket.serviceRestart", {}, locale));
        expect(text).not.toContain("client.proxyWebSocket");
        details.add(text);
      }
      expect(details.size).toBe(4);
    } finally {
      setGuiLanguage(previous);
    }
  });

  it("keeps upstream reasons while hiding echoed credentials", () => {
    const text = requestErrorDetails({ message: "HTTP 502: Bearer test-secret",
      additionalDetails: 'upstream timeout: https://user:pass@example.com?token=query-secret, "api_key":"key-secret"' });
    expect(text).toContain("HTTP 502");
    expect(text).toContain("upstream timeout");
    for (const secret of ["test-secret", "user:pass", "query-secret", "key-secret"]) expect(text).not.toContain(secret);
    expect(requestErrorDetails({ message: " same ", additionalDetails: "same" })).toBe("same");
  });

  it("retains retry details after completion, history refresh, and a new reply", () => {
    let value = reduceConversation(conversation(thread), retry());
    const records = value.turns[0].requestErrors;
    expect(value.error).toBe("");
    expect(value.turns[0].retryError).toEqual(retry().params.error);
    value = reduceConversation(value, { method: "turn/completed", params: {
      turn: { id: "first", status: "completed", items: [], error: null } } });
    value = conversation({ ...thread, turns: [{ id: "first", status: "completed", items: [] }] }, value);
    value = reduceConversation(value, { method: "turn/started", params: {
      turn: { id: "second", status: "inProgress", items: [] } } });
    expect(value.turns[0].retryError).toEqual(retry().params.error);
    expect(value.turns[0].requestErrors).toEqual(records);
    expect(value.turns[1].retryError).toBeUndefined();
    expect(value.turns[1].error).toBeUndefined();
    expect(value.turns[1].requestErrors).toBeUndefined();
  });

  it("retains retries at one position and preserves later failures separately", () => {
    let value = reduceConversation(conversation(thread), retry());
    const firstId = value.turns[0].requestErrors![0].id;
    value = reduceConversation(value, retry());
    expect(value.turns[0].requestErrors).toHaveLength(2);
    expect(value.turns[0].requestErrors![0].id).toBe(firstId);
    value = reduceConversation(value, { method: "item/completed", params: { turnId: "first",
      item: { id: "command", type: "commandExecution", command: "npm test", status: "completed" } } });
    value = reduceConversation(value, { method: "error", params: { turnId: "first", willRetry: false,
      error: { message: "HTTP 429" } } });
    const turn = value.turns[0];
    expect(turn.requestErrors?.map((record) => record.afterItemId)).toEqual([null, null, "command"]);
    expect(turn.requestErrors?.map((record) => record.willRetry)).toEqual([true, true, false]);
    expect(turnMessageGroups(turn, { visibleItems: turn.items, followsInterruption: false })
      .map((group) => group.type)).toEqual(["error", "work", "error"]);
  });

  it("anchors final errors delivered only by completion and avoids duplicate lifecycle errors", () => {
    let value = reduceConversation(conversation(thread), retry());
    const completed: GuiEvent = { method: "turn/completed", params: { turn: {
      id: "first", status: "failed", error: { message: "HTTP 429" },
      items: [{ id: "partial", type: "agentMessage", text: "部分回复" }],
    } } };
    value = reduceConversation(value, completed);
    value = reduceConversation(value, completed);
    value = conversation({ ...thread, turns: [completed.params.turn!] }, value);
    expect(value.turns[0].requestErrors).toHaveLength(2);
    expect(value.turns[0].requestErrors?.at(-1)?.afterItemId).toBe("partial");
    expect(value.turns[0].requestErrors?.at(-1)?.willRetry).toBe(false);
  });

  it("keeps errors at hidden reasoning and replaced local echoes without moving them to the end", () => {
    const items = [{ id: "echo", type: "userMessage", localEcho: true },
      { id: "empty", type: "reasoning", summary: [] }];
    let value = reduceConversation(conversation({ ...thread,
      turns: [{ ...thread.turns![0], items: [items[0]] }] }), retry());
    value = reduceConversation(value, { method: "item/completed", params: { turnId: "first",
      item: { id: "server", type: "userMessage" } } });
    value = reduceConversation(value, { method: "item/started", params: { turnId: "first", item: items[1] } });
    value = reduceConversation(value, retry());
    const options = { visibleItems: value.turns[0].items, followsInterruption: false };
    expect(turnMessageGroups(value.turns[0], options).map(group => group.type)).toEqual(["message", "error"]);
    value = reduceConversation(value, { method: "item/completed", params: { turnId: "first",
      item: { id: "answer", type: "agentMessage", text: "完成" } } });
    const turn = value.turns[0];
    expect(turn.requestErrors?.map((record) => requestErrorPosition(turn, record))).toEqual([1, 1]);
    expect(turnMessageGroups(turn, { ...options, visibleItems: turn.items }).map((group) => group.type))
      .toEqual(["message", "error", "message"]);
    expect(turnMessageGroups(turn, { ...options, visibleItems: turn.items.slice(2) })
      .filter((group) => group.type === "error")).toHaveLength(0);
  });

  it("replaces retry details with the latest error and retains the final failure", () => {
    let value = reduceConversation(conversation(thread), retry());
    value = reduceConversation(value, { method: "error", params: { turnId: "first", willRetry: false,
      error: { message: "HTTP 429 Too Many Requests", additionalDetails: "quota exceeded" } } });
    value = reduceConversation(value, { method: "turn/completed", params: {
      turn: { id: "first", status: "failed", items: [] } } });
    expect(value.error).toBe("");
    expect(value.turns[0].error?.additionalDetails).toBe("quota exceeded");
  });

  it("shows a final history failure even when its stored records only contain retries", () => {
    const turn = { ...reduceConversation(conversation(thread), retry()).turns[0],
      status: "failed", error: { message: "HTTP 429" } };
    expect(visibleTurnRequestErrors(turn)).toMatchObject([
      { willRetry: false, error: { message: "HTTP 429" } },
    ]);
    expect(turn.requestErrors).toHaveLength(1);
    expect(turn.requestErrors![0].willRetry).toBe(true);
  });

  it('keeps errors beyond the newer edge of a bounded window unmounted', () => {
    const items = Array.from({ length: 100 }, (_, index) => ({ id: `item-${index}`, type: 'agentMessage' }));
    const turn = { id: 'long', status: 'failed', items, requestErrors: items.map((item, index) => ({
      id: `error-${index}`, afterItemId: item.id, itemCount: index + 1, willRetry: false,
      error: { message: 'Retry' },
    })) };
    const groups = turnMessageGroups(turn, { visibleItems: items.slice(0, 10), followsInterruption: false });
    expect(groups).toMatchObject([{ type: 'error', error: { id: 'error-9' },
      earlier: Array.from({ length: 9 }, (_, index) => ({ record: { id: `error-${index}` } })),
    }]);
  });

  it("uses the active turn for older events and never assigns background errors to the selected conversation", () => {
    const value = conversation(thread);
    const notification = retry();
    delete notification.params.turnId;
    const state = { ...initialState(), selected: "two", conversations: {
      one: value, two: conversation({ ...thread, id: "two" }),
    } };
    const next = reduceEvent(state, notification);
    expect(next.conversations.one.turns[0].retryError).toBeDefined();
    expect(next.conversations.two.turns[0].retryError).toBeUndefined();
    const noActive = { ...value, activeTurn: null };
    expect(reduceConversation(noActive, notification).turns).toBe(noActive.turns);
  });
});
