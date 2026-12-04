import { TurnRetryProvider } from "../../../shared/chat/TurnRetryContext";
import { retryableTurnTarget } from "../../../shared/chat/turnRetry";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Messages } from "../src/pages/codexGui/Messages";
import { conversation, reduceConversation } from "../../../shared/conversation/events";
import styles from "../../../shared/conversation/styles.module.less";
import { ChatMessages } from "../../../shared/remote-chat/views/ChatMessages";
import type { Conversation } from "../../../shared/conversation/types";
import "../../web/src/styles.css";
import "../../../shared/remote-chat/views/chat.css";
import "../src/pages/codexGui/remote/remoteGui.less";

const REFRESH_MS = 100;
const remote = new URLSearchParams(location.search).has('remote');
const initial = reduceConversation(conversation({ id: "test", cwd: "", preview: "", updatedAt: 1,
  turns: [{ id: "first", status: "inProgress", items: [
    { id: "question", type: "userMessage", content: [{ type: "text", text: "请检查连接" }] },
    { id: "before", type: "agentMessage", phase: "commentary", text: "正在检查连接，这是中断前的进度。" },
  ] }] }), { method: "error", params: { turnId: "first", willRetry: true,
  error: { message: "Reconnecting... 4/5 unexpected status 502 Bad Gateway: upstream timed out, "
    + "url: http://localhost:8080/v1/responses",
  eventId: "retry-1", occurredAtMs: Date.now(), retryAtMs: Date.now() + 90_000,
  additionalDetails: `upstream timed out\n${"response".repeat(100)}` } } });

function MessageSurface({ value }: { value: Conversation }) {
  const footer = <input aria-label="消息" />;
  if (remote) return <main className={`chat-page ${styles.page} gui-remote-workspace`}
    style={{ flex: 1, minHeight: 0 }}><div className="chat-conversation">
    <ChatMessages thread={{ ...value.thread, turns: value.turns }} footer={footer} />
  </div></main>;
  return <main className={`${styles.page} ${styles.collapsed}`} style={{ flex: 1 }}>
    <div className={styles.workspace}><Messages selected="test" value={value} footer={footer} /></div>
  </main>;
}

function Harness() {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    const timer = setInterval(() => setValue((current) => reduceConversation(current, {
      method: "thread/tokenUsage/updated", params: { tokenUsage: {
        total: { totalTokens: current.tokens + 1 }, last: { totalTokens: 1 },
      } },
    })), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const resume = () => setValue((current) => reduceConversation(current, { method: "item/agentMessage/delta", params: {
    turnId: "first", itemId: "before", delta: "连接已恢复，正在继续检查。",
  } }));
  const nextReply = () => setValue((current) => {
    const completed = reduceConversation(current, { method: "turn/completed", params: {
      turn: { id: "first", status: "completed", items: [
        { id: "final", type: "agentMessage", phase: "final_answer", text: "连接检查完成。" },
      ] },
    } });
    return reduceConversation(completed, { method: "turn/started", params: {
      turn: { id: "second", status: "inProgress", items: [] },
    } });
  });
  return <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    <nav><button onClick={resume}>恢复连接</button><button onClick={nextReply}>继续对话</button>
      <output aria-label="刷新次数">{value.tokens}</output></nav>
    <TurnRetryProvider target={retryableTurnTarget("test", value.turns)} disabled={false} onRetry={async () => {
      resume();
      return true;
    }}><MessageSurface value={value} /></TurnRetryProvider>
  </div>;
}

const css = document.createElement("style");
css.textContent = "*{box-sizing:border-box}body{margin:0;font-family:Microsoft YaHei,sans-serif}"
  + ":root{--ink:#233329;--panel:#fff;--line:#dfe6e1;--muted:#66796d;--green:#168348}";
document.head.append(css);
createRoot(document.getElementById("root")!).render(<Harness />);
