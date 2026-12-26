// Driven by the isolated Rust fixture. All Codex calls use the generated routing config.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { connectLoopbackAppServer } from "./codex-app-server-client.mjs";
import { guiContextCatalog } from "./gui-context-catalog.mjs";

const [home, scenario, endpoint] = process.argv.slice(2);
assert.equal(basename(home), "external-codex");
assert.equal(new URL(endpoint).hostname, "127.0.0.1");
const legacy = scenario === "provider";
const expectedProvider = legacy ? "codex-switch-local" : "openai";
const options = { cwd: home, sandbox: "read-only", approvalPolicy: "never" };
const catalog = join(home, "fixture-catalog.json").replaceAll("\\", "/");
const state = join(home, "fixture-thread.json");
const forkState = join(home, "fixture-fork.json");
const inherited = join(home, "fixture-inherited.bin");
await writeFile(catalog, JSON.stringify(guiContextCatalog(null)));

async function start() {
  const client = connectLoopbackAppServer({
    executable: process.env.CODEX_GUI_TEST_CLI, home, cwd: home,
    overrides: ['model="gpt-5.4"', `model_catalog_json=${JSON.stringify(catalog)}`,
      'chatgpt_base_url="http://127.0.0.1:1"'],
  });
  try {
    await client.initialize();
    const { config } = await client.rpc("config/read");
    assert.equal(config.model_provider, expectedProvider);
    assert.equal(config.model_providers["codex-switch-local"].base_url, endpoint);
    assert.equal(config.model_providers["codex-switch-local"].requires_openai_auth, true);
    const native = endpoint.replace(/\/v1$/, "/codex-switch-official/v1");
    assert.equal(config.openai_base_url ?? null, legacy ? null : native);
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}

async function sendTurn(client, threadId, text) {
  const { turn } = await client.rpc("turn/start", { threadId, input: [{ type: "text", text }] });
  const { params } = await client.waitFor(event =>
    event.method === "turn/completed" && event.params.turn.id === turn.id);
  assert.equal(params.turn.status, "completed", params.turn.error?.message);
  await writeFile(state, JSON.stringify({ threadId, expectedTurnId: turn.id }));
  return turn.id;
}

// Let Codex choose a real byte cutoff. The parent can grow when more turns are
// appended, but switches must keep the prefix inherited by the child intact.
async function fork(client, parent, turnId) {
  const { thread } = await client.rpc("thread/fork", { ...options, threadId: parent.id, excludeTurns: true });
  const metadata = JSON.parse((await readFile(thread.path, "utf8")).split("\n", 1)[0]).payload;
  assert.equal(metadata.history_mode, "paginated");
  assert.equal(metadata.history_base.thread_id, parent.id);
  const cutoff = metadata.history_base.end_byte_offset;
  const bytes = await readFile(parent.path);
  assert.ok(cutoff > 0 && cutoff <= bytes.length);
  await writeFile(inherited, bytes.subarray(0, cutoff));
  await writeFile(forkState, JSON.stringify({ threadId: thread.id, turnId }));
}

async function checkFork(client, parent) {
  const { threadId, turnId } = JSON.parse(await readFile(forkState, "utf8"));
  const prefix = await readFile(inherited);
  assert.ok(prefix.equals((await readFile(parent.path)).subarray(0, prefix.length)));
  const { data } = await client.rpc("thread/turns/list", { threadId, limit: 10 });
  assert.deepEqual(data.map(turn => turn.id), [turnId]);
  const child = await client.rpc("thread/resume", { ...options, threadId, excludeTurns: true });
  assert.equal(child.modelProvider, expectedProvider);
  assert.equal(child.thread.modelProvider, expectedProvider);
}

if (scenario === "first") {
  const client = await start();
  try {
    const { thread } = await client.rpc("thread/start", options);
    assert.equal(thread.modelProvider, "openai");
    const firstTurn = await sendTurn(client, thread.id, "Ordinary local turn");
    await fork(client, thread, firstTurn);
  } finally {
    await client.close();
  }
}

// A fresh app-server must pick the saved provider without a modelProvider override.
const client = await start();
try {
  const saved = JSON.parse(await readFile(state, "utf8"));
  const resumed = await client.rpc("thread/resume", { ...options, threadId: saved.threadId });
  assert.equal(resumed.modelProvider, expectedProvider);
  assert.equal(resumed.thread.modelProvider, expectedProvider);
  await checkFork(client, resumed.thread);
  if (legacy) {
    await sendTurn(client, saved.threadId, "Third party turn");
  } else {
    const sample = await client.rpc("thread/sample", {
      ...saved, prompt: "Suggest a next message as JSON.", threadSource: "composer_predictions",
      turnTrigger: "composer_predictions", responsesapiClientMetadata: { source: "composer_predictions" },
    });
    assert.equal(sample.sourceTurnId, saved.expectedTurnId);
    assert.equal(JSON.parse(sample.text).suggestion, "Run the next test");
  }
} finally {
  await client.close();
}
