// Driven by the Rust loopback fixture. No user account or external model service is needed.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { connectLoopbackAppServer } from "./codex-app-server-client.mjs";
import { guiContextCatalog } from "./gui-context-catalog.mjs";

const [home, scenario] = process.argv.slice(2);
const config = await readFile(join(home, "config.toml"), "utf8");
const provider = config.match(/^model_provider\s*=\s*["']([^"']+)["']/m)?.[1];
assert.ok(provider === "codex-switch-gui" || provider === "codex-switch-local");
const executable = process.env.CODEX_GUI_TEST_CLI;
const catalog = guiContextCatalog(null);
catalog.models[0].input_modalities = ["text", "image"];
// Codex 0.180 sends response.interrupt for steering on Responses Lite models.
const draftSteer = scenario === "draft-steer";
const hostSteer = scenario === "host-steer" || draftSteer;
const silentSteer = scenario === "silent-steer";
const steering = hostSteer || silentSteer || ["steer", "recover-steer", "resumed-steer"].includes(scenario);
const restart = scenario === "cli-restart";
const countTool = hostSteer || scenario === "steer" || restart;
if (steering) catalog.models[0].use_responses_lite = !hostSteer;
const catalogPath = join(home, "fixture-models.json").replaceAll("\\", "/");
await writeFile(catalogPath, JSON.stringify(catalog));
const start = () => connectLoopbackAppServer({
  executable, home, cwd: tmpdir(),
  overrides: [`model_catalog_json=${JSON.stringify(catalogPath)}`, 'model="gpt-5.4"',
    "thread_unload_delay_secs=0"],
});
let client = start();

async function publish(stage, value) {
  const path = join(home, scenario + "-" + stage);
  await writeFile(path + ".tmp", JSON.stringify(value));
  await rename(path + ".tmp", path);
}

async function completeFixtureTool() {
  const call = await client.waitFor(event => event.method === "item/tool/call");
  assert.equal(call.params.tool, "fixture_check");
  assert.equal(call.params.callId, "call_1");
  client.respond(call.id, { contentItems: [{ type: "inputText", text: "checked-once" }], success: true });
}

async function waitForMarker(stage, timeout) {
  const deadline = Date.now() + timeout;
  while (!existsSync(join(home, scenario + "-" + stage))) {
    assert.ok(Date.now() < deadline, "Host did not reach the steering checkpoint");
    await delay(5);
  }
}

async function steerDuringReply(threadId, turnId) {
  if (draftSteer) await waitForMarker("draft", 5000);
  else await client.waitFor(event => event.method === "item/agentMessage/delta" && event.params.turnId === turnId
    && (scenario !== "resumed-steer" || event.params.delta.includes("resumed-text")));
  if (scenario === "recover-steer" || silentSteer) {
    await client.waitFor(event => event.method === "item/completed" && event.params.turnId === turnId
      && event.params.item.text === "keep-before-steer");
  }
  const params = { threadId, expectedTurnId: turnId };
  if (hostSteer) {
    // Let the Rust host snapshot the active generation before either RPC is sent.
    await publish("pending", params);
  }
  if (hostSteer || silentSteer) {
    // A silent recovery must already have sent its create before these additions.
    await waitForMarker("bound", silentSteer ? 5000 : 2000);
  }
  const results = await Promise.all(["First addition", "Second addition"].map(async text => {
    const result = await client.rpc("turn/steer", { ...params, input: [{ type: "text", text }] });
    assert.equal(result.turnId, turnId);
    return result;
  }));
  // The streaming fixtures wait for both RPCs before ending the interrupted reply.
  if (countTool || scenario === "resumed-steer") await publish("accepted", results);
}

async function sendTurn(threadId, text, { image = false, fails = false } = {}) {
  const input = [{ type: "text", text }];
  if (image) input.push({
    type: "image",
    url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  });
  const { turn } = await client.rpc("turn/start", { threadId, input });
  if (countTool && image) await completeFixtureTool();
  if (steering && image) await steerDuringReply(threadId, turn.id);
  if (scenario === "cancel") {
    await client.waitFor(event => event.method === "item/agentMessage/delta" && event.params.turnId === turn.id);
    await client.rpc("turn/interrupt", { threadId, turnId: turn.id });
  }
  const { params } = await client.waitFor((event) =>
    event.method === "turn/completed" && event.params.turn.id === turn.id);
  const expected = scenario === "cancel" ? "interrupted" : fails ? "failed" : "completed";
  assert.equal(params.turn.status, expected, params.turn.error?.message);
  if (fails) {
    const failure = JSON.stringify(params.turn.error);
    assert.doesNotMatch(failure, /private-close-text/);
    if (provider === "codex-switch-gui") {
      assert.match(failure, /client\.proxyWebSocket\.interrupted/);
      if (scenario === "uncertain-tool" || scenario === "recover-failed") {
        const reason = JSON.parse(params.turn.error.message).error.proxy_reason;
        assert.equal(reason, scenario === "uncertain-tool" ? "service_restart" : "connection_closed");
      }
    } else {
      assert.doesNotMatch(failure, /client\.proxyWebSocket\.interrupted|proxy_reason/);
    }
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
    ...(countTool ? { dynamicTools: [{
      name: "fixture_check", description: "Count a local fixture action",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    }] } : {}),
  });
  assert.equal(thread.modelProvider, provider, "The CLI must load the isolated proxy provider");
  const mustStop = ["recover-failed", "uncertain-tool"].includes(scenario);
  await sendTurn(thread.id, "Look at this image", { image: true, fails: mustStop });
  // Keep the CLI alive beyond the first retry. Process exit must not mask a missed interrupt.
  if (scenario === "cancel") await delay(1400);
  if (steering || restart || ["partial-text", "recover-tool", "recover-failed"].includes(scenario)) {
    const history = await client.rpc("thread/read", { threadId: thread.id, includeTurns: true });
    assert.equal(history.thread.turns.length, 1);
    const { items } = history.thread.turns[0];
    const users = items.filter(item => item.type === "userMessage").map(item => item.content[0].text);
    const additions = steering ? ["First addition", "Second addition"] : [];
    assert.deepEqual(users, ["Look at this image", ...additions]);
    const messages = items.filter(item => item.type === "agentMessage").map(item => item.text);
    if (scenario === "partial-text") assert.deepEqual(messages, ["partial-" + "字".repeat(26), "local-ok"]);
    if (scenario === "recover-tool") assert.deepEqual(messages, ["local-ok"]);
    if (scenario === "recover-failed") assert.deepEqual(messages, ["kept-after-failure"]);
    if (countTool) {
      assert.deepEqual(messages, ["local-ok"]);
      assert.equal(items.filter(item => item.type === "dynamicToolCall").length, 1);
    }
    if (scenario === "recover-steer" || scenario === "resumed-steer" || silentSteer) {
      assert.deepEqual(messages, ["keep-before-steer", "local-ok"]);
    }
  }
  if (scenario === "resume") {
    await client.close();
    client = start();
    await client.initialize();
    await client.rpc("thread/resume", { threadId: thread.id, cwd: home, config: {},
      sandbox: "read-only", approvalPolicy: "never" });
  }
  if (scenario === "toggle") await rejoin(thread.id);
  if (scenario !== "cancel" && !mustStop) {
    await sendTurn(thread.id, "Plain text follow-up", { fails: scenario === "interrupted-fallback" });
  }
  if (scenario === "toggle") {
    await rejoin(thread.id);
    await sendTurn(thread.id, "Continue incrementally");
    await sendTurn(thread.id, "Confirm new anchor");
  }
  if (["resume", "partial-text"].includes(scenario)) await sendTurn(thread.id, "Continue incrementally");
  if (countTool) assert.equal(client.events.filter(event => event.method === "item/tool/call").length, 1);
  if (scenario === "incremental") {
    await sendTurn(thread.id, "Reconstruct after disconnect");
    await sendTurn(thread.id, "Use the new anchor");
    await sendTurn(thread.id, "Do not repeat this turn", { fails: true });
  }
} finally {
  await client.close();
}
