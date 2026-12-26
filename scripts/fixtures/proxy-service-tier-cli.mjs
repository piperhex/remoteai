// Invoked by the isolated Rust service-tier fixture. The only model endpoint is its loopback listener.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { connectLoopbackAppServer } from "./codex-app-server-client.mjs";
import { guiContextCatalog } from "./gui-context-catalog.mjs";

const [address, model] = process.argv.slice(2);
const { CODEX_HOME: root, CODEX_GUI_TEST_CLI: executable } = process.env;
assert.equal(basename(root), "external-codex");
assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
assert.ok(executable);
await mkdir(root, { recursive: true });
const home = await mkdtemp(join(root, "tier-"));
const catalog = guiContextCatalog(null);
Object.assign(catalog.models[0], {
  slug: model, display_name: model, additional_speed_tiers: ["fast"], default_service_tier: "default",
  service_tiers: [{ id: "priority", name: "Fast", description: "Fixture priority" }],
});
const catalogPath = join(home, "models.json").replaceAll("\\", "/");
await writeFile(catalogPath, JSON.stringify(catalog));
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const account = "tier-fixture";
const claims = { email: "tier@example.test", exp: 2114304000,
  "https://api.openai.com/auth": { chatgpt_account_id: account, chatgpt_plan_type: "plus" } };
await writeFile(join(home, "auth.json"), JSON.stringify({
  auth_mode: "chatgpt", last_refresh: new Date().toISOString(),
  tokens: { account_id: account, access_token: "fixture-login", refresh_token: "fixture-refresh",
    id_token: [encode({ alg: "none", typ: "JWT" }), encode(claims), "fixture"].join(".") },
}));
const client = connectLoopbackAppServer({ executable, home, cwd: home, overrides: [
  'model_provider="openai"', `openai_base_url=${JSON.stringify(address)}`,
  `model_catalog_json=${JSON.stringify(catalogPath)}`, `model=${JSON.stringify(model)}`, 'service_tier="priority"',
] });
try {
  await client.initialize();
  const { thread } = await client.rpc("thread/start", { cwd: home, sandbox: "read-only", approvalPolicy: "never" });
  assert.equal(thread.modelProvider, "openai");
  for (const extra of [{}, { serviceTierForTurn: "default" }, {}]) {
    const { turn } = await client.rpc("turn/start", {
      threadId: thread.id, input: [{ type: "text", text: "Fixture question" }], ...extra,
    });
    const { params } = await client.waitFor(e => e.method === "turn/completed" && e.params.turn.id === turn.id);
    assert.equal(params.turn.status, "completed", params.turn.error?.message);
  }
} finally {
  await client.close();
}
