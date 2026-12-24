// Driven by the Rust loopback fixture. No user account or external model service is needed.
import { strict as assert } from "node:assert";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { connectAppServer } from "./codex-app-server-client.mjs";
import { guiContextCatalog } from "./gui-context-catalog.mjs";

const [home, scenario] = process.argv.slice(2);
const config = await readFile(join(home, "config.toml"), "utf8");
const provider = config.match(/^model_provider\s*=\s*["']([^"']+)["']/m)?.[1];
assert.ok(provider === "codex-switch-gui" || provider === "codex-switch-local");
const executable = process.env.CODEX_GUI_TEST_CLI;
const blocked = "http://127.0.0.1:1";
const catalog = guiContextCatalog(null);
catalog.models[0].input_modalities = ["text", "image"];
// Codex 0.180 sends response.interrupt for steering on Responses Lite models.
if (scenario === "steer") catalog.models[0].use_responses_lite = true;
const catalogPath = join(home, "fixture-models.json").replaceAll("\\", "/");
await writeFile(catalogPath, JSON.stringify(catalog));
const env = {
  OPENAI_API_KEY: "", CODEX_API_KEY: "", OPENAI_BASE_URL: "",
  HTTP_PROXY: blocked, HTTPS_PROXY: blocked, ALL_PROXY: blocked, NO_PROXY: "127.0.0.1",
  USERPROFILE: home, HOME: home, APPDATA: home, LOCALAPPDATA: home,
};
const start = () => connectAppServer({
  executable, home, cwd: tmpdir(), env,
  overrides: [`model_catalog_json=${JSON.stringify(catalogPath)}`, 'model="gpt-5.4"',
    'cli_auth_credentials_store="file"', "check_for_update_on_startup=false", "analytics.enabled=false",
    "features.plugins=false", "features.apps=false", "thread_unload_delay_secs=0"],
});
let client = start();

async function steerDuringReply(threadId, turnId) {
  await client.waitFor(event => event.method === "item/agentMessage/delta" && event.params.turnId === turnId);
  for (const text of ["First addition", "Second addition"]) {
    const result = await client.rpc("turn/steer", {
      threadId, expectedTurnId: turnId, input: [{ type: "text", text }],
    });
    assert.equal(result.turnId, turnId);
  }
  // Let the upstream finish only once both messages have been accepted.
  await writeFile(join(home, "steered"), "");
}

async function sendTurn(threadId, text, { image = false, fails = false } = {}) {
  const input = [{ type: "text", text }];
  if (image) input.push({
    type: "image",
    url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  });
  const { turn } = await client.rpc("turn/start", { threadId, input });
  if (scenario === "steer" && image) await steerDuringReply(threadId, turn.id);
  const { params } = await client.waitFor((event) =>
    event.method === "turn/completed" && event.params.turn.id === turn.id);
  assert.equal(params.turn.status, fails ? "failed" : "completed", params.turn.error?.message);
  if (fails) {
    const failure = JSON.stringify(params.turn.error);
    if (provider === "codex-switch-gui") assert.match(failure, /client\.proxyWebSocket\.interrupted/);
    else assert.doesNotMatch(failure, /client\.proxyWebSocket\.interrupted/);
  }
}

async function rejoin(threadId) {
  // waitFor searches the full event history. Only this unload can acknowledge the rejoin.
  client.events.length = 0;
  await client.rpc("thread/unsubscribe", { threadId });
  await client.waitFor(event => event.method === "thread/closed" && event.params.threadId === threadId);
  await client.rpc("thread/resume", { threadId, modelProvider: provider, config: {},
    sandbox: "read-only", approvalPolicy: "never" });
}

try {
  await client.initialize();
  const { thread } = await client.rpc("thread/start", {
    cwd: home, sandbox: "read-only", approvalPolicy: "never",
  });
  assert.equal(thread.modelProvider, provider, "The CLI must load the isolated proxy provider");
  await sendTurn(thread.id, "Look at this image", { image: true, fails: scenario === "partial-text" });
  if (scenario === "partial-text") {
    const history = await client.rpc("thread/read", { threadId: thread.id, includeTurns: true });
    const items = history.thread.turns[0].items.filter(item => item.type === "agentMessage");
    assert.deepEqual(items.map(item => item.text), ["partial-" + "字".repeat(26)]);
  }
  if (scenario === "resume") {
    await client.close();
    client = start();
    await client.initialize();
    await client.rpc("thread/resume", { threadId: thread.id, cwd: home, config: {},
      sandbox: "read-only", approvalPolicy: "never" });
  }
  if (scenario === "toggle") await rejoin(thread.id);
  await sendTurn(thread.id, "Plain text follow-up", { fails: scenario === "interrupted-fallback" });
  if (scenario === "toggle") {
    await rejoin(thread.id);
    await sendTurn(thread.id, "Continue incrementally");
    await sendTurn(thread.id, "Confirm new anchor");
  }
  if (["resume", "partial-text"].includes(scenario)) await sendTurn(thread.id, "Continue incrementally");
  if (scenario === "incremental") {
    await sendTurn(thread.id, "Reconstruct after disconnect");
    await sendTurn(thread.id, "Use the new anchor");
    await sendTurn(thread.id, "Do not repeat this turn", { fails: true });
  }
} finally {
  await client.close();
}
