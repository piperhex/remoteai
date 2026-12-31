// Real CLI integration with a local model fixture: no credentials or model quota required.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connectLoopbackAppServer } from "./fixtures/codex-app-server-client.mjs";
import { guiContextCatalog } from "./fixtures/gui-context-catalog.mjs";

assert.ok(process.argv[2], "Pass the Codex executable path");
const home = await mkdtemp(join(tmpdir(), "gui-conversation-tools-"));
const catalog = join(home, "models.json");
const catalogData = guiContextCatalog(null);
catalogData.models[0].supported_reasoning_levels.push({ effort: "high", description: "High" });
catalogData.models.push({ ...catalogData.models[0], slug: "fixture-other", display_name: "Other fixture" });
await writeFile(catalog, JSON.stringify(catalogData));
const tools = JSON.parse(await readFile(new URL(
  "../apps/desktop/src-tauri/src/codex_gui/conversation_tools/tools.json", import.meta.url), "utf8"));
const requests = [];
const calls = [];
const snapshots = [];
const authorizations = [];
const createArguments = { requestId: "create-model-smoke", message: "Model choice smoke",
  title: "Initial title smoke", model: "fixture-other", effort: "low" };
const deviceId = "fixture-pc";
const expectedCalls = [
  { name: "gui_list_running_conversations", arguments: {} },
  { name: "gui_list_computers", arguments: {} },
  { name: "gui_create_conversation", arguments: { deviceId, ...createArguments } },
  { name: "gui_list_running_conversations", arguments: { deviceId } },
  { name: "gui_read_conversation", arguments: { deviceId, threadId: "fixture-thread" } },
  { name: "gui_send_message", arguments: {
    deviceId, threadId: "fixture-thread", requestId: "follow-up", message: "Check the result",
  } },
];

async function mcp(message, response, authorized) {
  authorizations.push(authorized);
  if (message.id === undefined) { response.writeHead(202).end(); return; }
  let result;
  if (message.method === "initialize") {
    result = { protocolVersion: "2025-03-26", capabilities: { tools: {} },
      serverInfo: { name: "codex_gui", version: "1.0.0" } };
  } else if (message.method === "tools/call") {
    calls.push(message.params);
    if (message.params.name === "gui_create_conversation") {
      const meta = message.params._meta["x-codex-turn-metadata"];
      const snapshot = await client.rpc("thread/resume", { threadId: meta.thread_id, excludeTurns: true });
      assert.equal(snapshot.thread.id, meta.thread_id);
      assert.equal(snapshot.thread.status.type, "active");
      assert.equal(snapshot.sandbox.type, "dangerFullAccess");
      assert.equal(snapshot.approvalPolicy, "never");
      assert.equal(meta.sandbox_mode, "danger-full-access");
      snapshots.push(meta.turn_id);
    }
    result = { content: [{ type: "text", text: JSON.stringify({ conversations: [], total: 0 }) }] };
  } else result = tools;
  response.writeHead(200, { "Content-Type": "application/json" })
    .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
}

function model(body, response) {
  requests.push(body);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`);
  const id = `response-${requests.length}`;
  const next = expectedCalls[calls.length];
  const item = !next ? { type: "message", id: `message-${requests.length}`, role: "assistant",
    content: [{ type: "output_text", text: "查询完成" }] }
    : { type: "function_call", id: `tool-call-${calls.length}`, call_id: `call-${calls.length}`,
      namespace: "mcp__codex_gui", name: next.name, arguments: JSON.stringify(next.arguments) };
  emit({ type: "response.created", response: { id } });
  emit({ type: "response.output_item.added", output_index: 0, item });
  emit({ type: "response.output_item.done", output_index: 0, item });
  emit({ type: "response.completed", response: { id, output: [item],
    usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 } } });
  response.end();
}

const server = createServer(async (request, response) => {
  if (request.method !== "POST") { response.writeHead(405).end(); return; }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  if (request.url === "/mcp") await mcp(body, response, request.headers.authorization === "Bearer fixture");
  else if (server.listenerCount("heldReply")) server.emit("heldReply", () => model(body, response));
  else model(body, response);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}`;
await writeFile(join(home, "config.toml"), `model = "gpt-5.4"
model_catalog_json = ${JSON.stringify(catalog.replaceAll("\\", "/"))}
model_provider = "fixture"
approval_policy = "never"
[model_providers.fixture]
name = "fixture"
base_url = "${base}/v1"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
`);
// MCP and the normal GUI overrides must all follow app-server, or the CLI drops the root overrides.
const client = connectLoopbackAppServer({ executable: resolve(process.argv[2]), home, cwd: home, overrides: [
  "thread_unload_delay_secs=0",
  `mcp_servers.codex_gui.url="${base}/mcp"`,
  'mcp_servers.codex_gui.http_headers={ Authorization = "Bearer fixture" }',
] });

async function unloadChild(threadId) {
  const first = client.events.length;
  assert.equal((await client.rpc("thread/unsubscribe", { threadId })).status, "unsubscribed");
  await client.waitFor(event => event.method === "thread/closed" && event.params.threadId === threadId
    && client.events.indexOf(event) >= first);
}

// Keep a real turn active until the follow-up is accepted. A stale steer must not start another turn.
async function checkActiveSteer(threadId) {
  const before = requests.length;
  const held = once(server, "heldReply", { signal: AbortSignal.timeout(30_000) });
  const input = [{ type: "text", text: "Say hello.", text_elements: [] }];
  const { turn } = await client.rpc("turn/start", { threadId, input });
  const [release] = await held;
  const params = { threadId, expectedTurnId: turn.id, input };
  try {
    const { thread } = await client.rpc("thread/read", { threadId, includeTurns: true });
    assert.equal(thread.status.type, "active");
    assert.equal(thread.turns.at(-1).id, turn.id);
    assert.equal((await client.rpc("turn/steer", params)).turnId, turn.id);
  } finally {
    release();
  }
  const done = await client.waitFor(event => event.method === "turn/completed" && event.params.turn.id === turn.id);
  assert.equal(done.params.turn.status, "completed");
  assert.ok(requests.length > before);
  for (const request of requests.slice(before)) {
    const meta = JSON.parse(request.client_metadata["x-codex-turn-metadata"]);
    assert.equal(meta.thread_id, threadId);
    assert.equal(meta.sandbox_mode, "danger-full-access");
  }
  const count = requests.length;
  await assert.rejects(client.rpc("turn/steer", params));
  assert.equal(requests.length, count);
}

// A loaded CLI thread can ignore thread/resume overrides. Exercise the RPCs used by an idle
// follow-up after the host saved a lower access mode, without asking the model to run any tools.
async function checkRestrictedFollowUp(threadId, selection) {
  const { thread } = await client.rpc("thread/read", { threadId, includeTurns: true });
  assert.equal(thread.id, threadId);
  assert.ok(["idle", "notLoaded"].includes(thread.status.type));
  const prior = await client.rpc("thread/resume", { threadId });
  assert.equal(prior.thread.status.type, "idle");
  assert.equal(prior.sandbox.type, "dangerFullAccess");
  assert.equal(prior.approvalPolicy, "never");
  assert.equal(prior.approvalsReviewer, "user");
  const updates = { sandboxPolicy: { type: "readOnly", networkAccess: false },
    approvalPolicy: "on-request", approvalsReviewer: "user" };
  await client.rpc("thread/settings/update", { threadId, ...updates });
  const granted = await client.rpc("thread/resume", { threadId });
  assert.equal(granted.thread.id, threadId);
  assert.equal(granted.thread.status.type, "idle");
  assert.equal(granted.sandbox.type, "readOnly");
  assert.equal(granted.sandbox.networkAccess, false);
  assert.equal(granted.approvalPolicy, "on-request");
  assert.equal(granted.approvalsReviewer, "user");
  // Check that the lightweight pre-send snapshot exposes the same authorization as the full resume.
  const latest = await client.rpc("thread/resume", { threadId, excludeTurns: true });
  assert.equal(latest.thread.id, threadId);
  assert.equal(latest.thread.status.type, "idle");
  assert.equal(latest.thread.cwd, granted.thread.cwd);
  for (const field of ["sandbox", "approvalPolicy", "approvalsReviewer", "activePermissionProfile"]) {
    assert.deepEqual(latest[field], granted[field]);
  }
  const before = requests.length;
  const priorCalls = calls.length;
  const { turn } = await client.rpc("turn/start", { threadId, sandboxPolicy: granted.sandbox,
    approvalPolicy: granted.approvalPolicy, approvalsReviewer: granted.approvalsReviewer,
    input: [{ type: "text", text: "Reply briefly", text_elements: [] }] });
  const done = await client.waitFor(event => event.method === "turn/completed" && event.params.turn.id === turn.id);
  assert.equal(done.params.turn.status, "completed");
  assert.equal(calls.length, priorCalls, "A follow-up must not invoke any tools");
  assert.ok(requests.length > before, "Restricted follow-up did not reach the model");
  for (const request of requests.slice(before)) {
    assert.equal(request.model, selection.model);
    assert.equal(request.reasoning.effort, selection.effort);
    const meta = JSON.parse(request.client_metadata["x-codex-turn-metadata"]);
    assert.equal(meta.thread_id, threadId);
    assert.equal(meta.sandbox_mode, "read-only");
  }
  const after = await client.rpc("thread/resume", { threadId });
  assert.deepEqual(after.sandbox, granted.sandbox);
  assert.equal(after.approvalPolicy, "on-request");
  assert.equal(after.approvalsReviewer, "user");
}

try {
  await client.initialize();
  const { thread } = await client.rpc("thread/start", {
    cwd: home, approvalPolicy: "never", sandbox: "read-only", config: { model_reasoning_effort: "high" },
  });
  await client.rpc("config/mcpServer/reload");
  for (let index = 0; index < 2; index++) {
    if (index) await client.rpc("thread/resume", { threadId: thread.id, config: {} });
    // The live turn can override the initial thread policy. Only the fixture MCP tools are called.
    const { turn } = await client.rpc("turn/start", { threadId: thread.id, sandboxPolicy: { type: "dangerFullAccess" },
      input: [{ type: "text", text: "查询正在运行的对话", text_elements: [] }] });
    await client.waitFor((event) => event.method === "turn/completed" && event.params.turn.id === turn.id);
    if (!index) assert.deepEqual(snapshots, [turn.id]);
  }
  for (const request of requests) {
    for (const tool of tools.tools) {
      assert.ok(JSON.stringify(request.tools).includes(tool.name), `Missing ${tool.name}`);
    }
  }
  assert.ok(requests.length > expectedCalls.length, "Model did not continue after the tool result");
  assert.deepEqual(calls.map(({ name, arguments: args }) => ({ name, arguments: args })), expectedCalls);
  for (const call of calls) {
    const caller = call._meta["x-codex-turn-metadata"];
    assert.equal(caller.thread_id, thread.id);
    assert.equal(caller.model, "gpt-5.4");
    assert.equal(caller.reasoning_effort, "high");
  }
  const caller = calls[0]._meta["x-codex-turn-metadata"];
  // Exercise the CLI contract used by the Rust creation path and a subsequent tool-driven follow-up.
  const inherited = { model: caller.model, effort: caller.reasoning_effort };
  for (const [selection, unload] of [[inherited, false], [createArguments, true]]) {
    const { thread: child, sandbox } = await client.rpc("thread/start", { cwd: home, model: selection.model,
      sandbox: "danger-full-access", approvalPolicy: "never", config: { model_reasoning_effort: selection.effort } });
    assert.equal(sandbox.type, "dangerFullAccess");
    if (selection.title) {
      const before = requests.length;
      await client.rpc("thread/name/set", { threadId: child.id, name: selection.title });
      assert.equal(requests.length, before, "An explicit title must not call the model");
      const named = await client.waitFor(event => event.method === "thread/name/updated"
        && event.params.threadId === child.id);
      assert.equal(named.params.threadName, selection.title, "All connected views must receive the initial title");
    }
    for (let index = 0; index < 2; index++) {
      if (index) await client.rpc("thread/resume", { threadId: child.id });
      const start = requests.length;
      const overrides = index ? {} : { model: selection.model, effort: selection.effort };
      const { turn } = await client.rpc("turn/start", { threadId: child.id, ...overrides,
        input: [{ type: "text", text: "Reply briefly", text_elements: [] }] });
      await client.waitFor((event) => event.method === "turn/completed" && event.params.turn.id === turn.id);
      assert.ok(requests.length > start, "Child conversation did not reach the model");
      for (const request of requests.slice(start)) {
        assert.equal(request.model, selection.model);
        assert.equal(request.reasoning.effort, selection.effort);
        const meta = JSON.parse(request.client_metadata["x-codex-turn-metadata"]);
        assert.equal(meta.sandbox_mode, "danger-full-access");
      }
      if (selection.title) {
        const saved = await client.rpc("thread/read", { threadId: child.id });
        assert.equal(saved.thread.name, selection.title, "The initial title must survive the first send and follow-up");
      }
    }
    if (unload) await unloadChild(child.id);
    else await checkActiveSteer(child.id);
    await checkRestrictedFollowUp(child.id, selection);
  }
  assert.ok(authorizations.length >= 3 && authorizations.every(Boolean), "MCP authentication missing");
  console.log("PASS: GUI MCP preserves routing, title, model and active turns. Idle follow-ups honor reduced access.");
} finally {
  await client.close();
  server.closeAllConnections(); server.close();
}
