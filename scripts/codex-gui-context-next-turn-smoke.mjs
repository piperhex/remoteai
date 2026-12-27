// Verify uninterrupted tools and deferred capacity changes on the installed CLI without model credits.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { guiContextCatalog } from "./fixtures/gui-context-catalog.mjs";

assert.ok(process.argv[2], "Pass the Codex executable path");
const root = await mkdtemp(join(tmpdir(), "gui-next-turn-"));
const home = join(root, "home");
await mkdir(home);
const catalog = join(home, "models.json");
await writeFile(catalog, JSON.stringify(guiContextCatalog(null)));
const bodies = [];
const nextCapacity = 384_000;
const overrides = capacity => ({ model_context_window: capacity, model_auto_compact_token_limit: capacity * 0.9 });
let releaseBackground;
let backgroundReceived;
const backgroundReady = new Promise((resolve) => { backgroundReceived = resolve; });
const server = createServer((request, response) => {
  let raw = "";
  request.on("data", (chunk) => { raw += chunk; });
  request.on("end", () => {
    bodies.push(JSON.parse(raw));
    const count = bodies.length;
    const respond = () => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const emit = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`);
      const item = count === 1
        ? { type: "function_call", id: "tool-1", call_id: "call-1", name: "fixture_wait", arguments: "{}" }
        : { type: "message", id: `message-${count}`, role: "assistant",
          content: [{ type: "output_text", text: "completed" }] };
      emit({ type: "response.created", response: { id: `response-${count}` } });
      emit({ type: "response.output_item.added", output_index: 0, item });
      emit({ type: "response.output_item.done", output_index: 0, item });
      emit({ type: "response.completed", response: { id: `response-${count}`, output: [item],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
      response.end();
    };
    if (raw.includes("hold-background")) {
      releaseBackground = respond;
      backgroundReceived();
    } else respond();
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
await writeFile(join(home, "config.toml"), `model = "gpt-5.4"
model_context_window = 200000
thread_unload_delay_secs = 0
model_catalog_json = ${JSON.stringify(catalog.replaceAll("\\", "/"))}
model_provider = "fixture"
approval_policy = "never"
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:${server.address().port}/v1"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
`);
const child = spawn(resolve(process.argv[2]), ["app-server", "-c", "features.step_model_switching=true"], {
  cwd: root, env: { ...process.env, CODEX_HOME: home }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
});
const pending = new Map();
const events = [];
let sequence = 0;
let stderr = "";
child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4000); });
const lines = createInterface({ input: child.stdout });
lines.on("line", (line) => {
  const value = JSON.parse(line);
  if (value.method) events.push(value);
  else {
    const call = pending.get(value.id);
    if (!call) return;
    pending.delete(value.id);
    clearTimeout(call.timer);
    if (value.error) call.reject(new Error(JSON.stringify(value.error)));
    else call.resolve(value.result);
  }
});
const send = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
const rpc = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence;
  const timer = setTimeout(() => reject(new Error(`Timed out: ${method}\n${stderr}`)), 20000);
  pending.set(id, { resolve, reject, timer });
  send({ id, method, params });
});
async function waitFor(predicate) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const found = events.find(predicate);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Event timed out: ${JSON.stringify(events).slice(-3000)}\n${stderr}`);
}
try {
  await rpc("initialize", { clientInfo: { name: "gui-next-turn-fixture", version: "1.0.0" },
    capabilities: { experimentalApi: true } });
  send({ method: "initialized" });
  const { thread } = await rpc("thread/start", { model: "gpt-5.4", cwd: root,
    dynamicTools: [{ type: "function", name: "fixture_wait", description: "Wait for fixture",
      inputSchema: { type: "object", properties: {}, additionalProperties: false } }] });
  const { turn } = await rpc("turn/start", { threadId: thread.id, model: "gpt-5.4", effort: "low",
    input: [{ type: "text", text: "Call fixture_wait, then finish." }] });
  const tool = await waitFor((event) => event.method === "item/tool/call");
  assert.equal(bodies.length, 1);
  const { thread: background } = await rpc("thread/start", { model: "gpt-5.4", cwd: root });
  const { turn: backgroundTurn } = await rpc("turn/start", { threadId: background.id,
    input: [{ type: "text", text: "hold-background" }] });
  let timer;
  try {
    await Promise.race([backgroundReady, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Background request not received")), 20_000);
    })]);
  } finally { clearTimeout(timer); }
  // A second viewer can request the new configuration while the original tool is still pending.
  const snapshot = await rpc("thread/resume", {
    threadId: thread.id, excludeTurns: true, config: overrides(nextCapacity),
  });
  assert.equal(snapshot.thread.status.type, "active");
  // Poll metadata while the request is waiting on a tool; the app server must stay responsive.
  for (let index = 0; index < 3; index++) {
    const read = await rpc("thread/read", { threadId: thread.id, includeTurns: false });
    assert.equal(read.thread.status.type, "active");
  }
  const capacity = () => events.filter(event => event.method === "thread/tokenUsage/updated"
    && event.params.threadId === thread.id).at(-1).params.tokenUsage.modelContextWindow;
  // A save is local to the GUI. Finish the original tool before the next user message.
  send({ id: tool.id, result: { contentItems: [{ type: "inputText", text: "Ready" }], success: true } });
  const finished = await waitFor(event => event.method === "turn/completed" && event.params.turn.id === turn.id);
  assert.equal(finished.params.turn.status, "completed");
  assert.equal(capacity(), 190000);
  const starts = events.filter(event => event.method === "turn/started" && event.params.threadId === thread.id);
  assert.equal(starts.length, 1);
  assert.equal(bodies.length, 3);
  assert.ok(JSON.stringify(bodies[2].input).includes("Ready"));
  const rejoin = async (capacity) => {
    const previousEvents = events.length;
    assert.equal((await rpc("thread/unsubscribe", { threadId: thread.id })).status, "unsubscribed");
    await waitFor((event) => event.method === "thread/closed" && event.params.threadId === thread.id
      && events.indexOf(event) >= previousEvents);
    const params = { threadId: thread.id, excludeTurns: true, model: snapshot.model,
      modelProvider: snapshot.modelProvider, cwd: snapshot.cwd, approvalPolicy: snapshot.approvalPolicy,
      approvalsReviewer: snapshot.approvalsReviewer, serviceTier: snapshot.serviceTier,
      config: capacity === null ? {} : overrides(capacity) };
    if (snapshot.activePermissionProfile) params.permissions = snapshot.activePermissionProfile.id;
    else params.sandbox = "read-only";
    const resumed = await rpc("thread/resume", params);
    assert.equal(resumed.thread.id, thread.id);
    assert.equal(resumed.model, snapshot.model);
    assert.deepEqual(resumed.activePermissionProfile, snapshot.activePermissionProfile);
  };
  await rejoin(nextCapacity);
  const sendNext = async () => {
    const result = await rpc("turn/start", { threadId: thread.id,
      input: [{ type: "text", text: "A new user question." }] });
    const done = await waitFor(event => event.method === "turn/completed" && event.params.turn.id === result.turn.id);
    assert.equal(done.params.turn.status, "completed");
    return capacity();
  };
  assert.equal(await sendNext(), 364800);
  assert.equal(bodies.length, 4);
  assert.equal(bodies[3].model, "gpt-5.4");
  const history = await rpc("thread/read", { threadId: thread.id, includeTurns: true });
  assert.equal(history.thread.turns[0].id, turn.id);
  assert.equal(history.thread.turns.length, 2);
  assert.equal(history.thread.turns[0].status, "completed");
  assert.equal(history.thread.turns.at(-1).status, "completed");
  assert.equal((await rpc("thread/read", { threadId: background.id })).thread.status.type, "active");
  releaseBackground();
  await waitFor((event) => event.method === "turn/completed" && event.params.turn.id === backgroundTurn.id);
  const backgroundUsage = events.filter((event) => event.method === "thread/tokenUsage/updated"
    && event.params.threadId === background.id).at(-1);
  assert.equal(backgroundUsage.params.tokenUsage.modelContextWindow, 190000);
  await rejoin(null);
  assert.equal(await sendNext(), 190000);
  console.log("PASS: tool at 190K, next turn 364.8K, no extra messages, concurrent turn isolated, reset 190K.");
} finally {
  for (const call of pending.values()) clearTimeout(call.timer);
  lines.close();
  child.kill();
  if (child.exitCode == null && child.signalCode == null) await once(child, "exit");
  server.closeAllConnections();
  server.close();
  child.stdin.destroy();
  child.stdout.destroy();
  child.stderr.destroy();
  if (dirname(resolve(root)) === resolve(tmpdir()) && root.startsWith(join(tmpdir(), "gui-next-turn-"))) {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
