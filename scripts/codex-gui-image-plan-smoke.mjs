// Run by gui_image_tool_uses_the_selected_plan_in_a_real_cli with the host's actual overrides.
// All credentials are synthetic. Neither model inference nor image generation uses a live service.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connectAppServer } from './fixtures/codex-app-server-client.mjs';

const executable = resolve(process.argv[2]);
const settings = JSON.parse(process.argv[3]);
const provider = 'codex-switch-gui';
const model = 'gpt-6.3-astra';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const env = {
  OPENAI_API_KEY: '', CODEX_API_KEY: '', NO_PROXY: 'localhost,127.0.0.1,::1',
  HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1',
};

function auth(plan) {
  const claims = {
    sub: 'fixture-user', email: 'user@example.invalid', exp: Math.floor(Date.now() / 1000) + 3600,
    'https://api.openai.com/auth': { chatgpt_plan_type: plan, chatgpt_account_id: 'fixture-account' },
  };
  const token = 'test.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature';
  return JSON.stringify({
    auth_mode: 'chatgpt', last_refresh: new Date().toISOString(),
    tokens: { access_token: token, id_token: token, account_id: 'fixture-account', refresh_token: 'fixture' },
  });
}

function config(url, enabled) {
  return `model = "${model}"
model_provider = "${provider}"
cli_auth_credentials_store = "file"
approval_policy = "never"
[features]
api_key_model_discovery = true
${enabled === undefined ? '' : 'image_generation = ' + enabled}
[model_providers.codex-switch-gui]
name = "Codex GUI"
base_url = "${url}"
model_catalog_url = "${url}/models"
wire_api = "responses"
requires_openai_auth = false
experimental_bearer_token = "fixture-token"
supports_websockets = false
http_headers = { "x-openai-actor-authorization" = "fixture-token" }
`;
}

function bundledCatalog(home) {
  const raw = execFileSync(executable, ['debug', 'models', '--bundled'], {
    cwd: home, env: { ...process.env, ...env, CODEX_HOME: home }, windowsHide: true,
    maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const entry = JSON.parse(raw).models.find(item => item.slug === model);
  assert.ok(entry?.input_modalities.includes('image'), 'Expected bundled vision model ' + model);
  return { models: [{ ...entry, visibility: 'list', supported_in_api: true }] };
}

// Incremental tools are part of history. Only the last declaration of functions.exec
// describes the current tool set after a previous Plus -> Free -> Plus change.
function toolList(body) {
  const additions = body.input.filter(item => item.type === 'additional_tools').flatMap(item => item.tools);
  const exec = [...(body.tools ?? []), ...additions]
    .filter(tool => tool.type === 'namespace' && tool.name === 'functions')
    .flatMap(tool => tool.tools).findLast(tool => tool.name === 'exec');
  assert.ok(exec?.description.includes('view_image'), 'Image viewing should remain available');
  return exec.description.includes('image_gen__imagegen');
}

function modelResponse(res, id, call) {
  const item = call ? {
    type: 'custom_tool_call', namespace: 'functions', name: 'exec', id: 'call-' + id, call_id: 'fixture-' + id,
    input: 'const r=await tools.image_gen__imagegen({prompt:"fixture"});generatedImage(r)',
  } : {
    type: 'message', role: 'assistant', id: 'answer-' + id, content: [{ type: 'output_text', text: 'Done' }],
  };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const emit = data => res.write('data: ' + JSON.stringify(data) + '\n\n');
  emit({ type: 'response.created', response: { id } });
  emit({ type: 'response.output_item.added', output_index: 0, item });
  emit({ type: 'response.output_item.done', output_index: 0, item });
  emit({ type: 'response.completed', response: { id, output: [item],
    usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 } } });
  res.end();
}

function loopback(catalog) {
  let sequence = 0;
  const state = {};
  async function handle(req, res) {
    const path = req.url.split('?')[0];
    if (req.method === 'GET' && path.endsWith('/models')) {
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(catalog));
    }
    if (req.method !== 'POST') return res.writeHead(404).end();
    let raw = '';
    for await (const chunk of req) raw += chunk;
    assert.equal(req.headers['x-openai-actor-authorization'], 'fixture-token');
    if (path.endsWith('/images/generations')) {
      assert.equal(req.headers.authorization, 'Bearer fixture-token');
      state.images.push(req.headers['x-codex-image-turn-id']);
      if (!state.deny) {
        return res.writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ created: Math.floor(Date.now() / 1000), data: [{ b64_json: png }] }));
      }
      return res.writeHead(403, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: { message: 'fixture denied generation' } }));
    }
    if (!path.endsWith('/responses')) return res.writeHead(404).end();
    const body = JSON.parse(raw);
    assert.equal(body.model, model);
    const first = state.advertised === undefined;
    if (first) state.advertised = toolList(body);
    modelResponse(res, 'reply-' + ++sequence, first && state.advertised);
  }
  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      state.error = error;
      res.writeHead(400).end();
    });
  });
  return { server, state };
}

async function send(client, state, threadId, expected) {
  Object.assign(state, { images: [], advertised: undefined, error: null });
  const input = [{ type: 'text', text: 'Generate a fixture image', text_elements: [] }];
  const { turn } = await client.rpc('turn/start', { threadId, input });
  const done = await client.waitFor(e => e.method === 'turn/completed' && e.params.turn.id === turn.id);
  if (state.error) throw state.error;
  assert.equal(done.params.turn.status, 'completed', done.params.turn.error?.message);
  assert.equal(state.advertised, expected, 'Unexpected image tool visibility');
  assert.deepEqual(state.images, expected ? [turn.id] : []);
  const image = client.events.find(e => e.method === 'item/completed' && e.params.turnId === turn.id
    && e.params.item.type === 'imageGeneration')?.params.item;
  if (!expected) return assert.equal(image, undefined);
  assert.equal(image?.status, state.deny ? 'failed' : 'completed');
  if (!state.deny) assert.equal(image.result, png);
}

async function rejoin(client, threadId, options) {
  const snapshot = await client.rpc('thread/resume', {
    threadId, modelProvider: provider, excludeTurns: true, config: options.config,
  });
  assert.equal(snapshot.thread.status.type, 'idle');
  const first = client.events.length;
  const result = await client.rpc('thread/unsubscribe', { threadId });
  assert.equal(result.status, 'unsubscribed');
  await client.waitFor(e => e.method === 'thread/closed' && e.params.threadId === threadId
    && client.events.indexOf(e) >= first);
  const resumed = await client.rpc('thread/resume', { ...options, threadId, excludeTurns: true });
  assert.equal(resumed.thread.id, threadId);
}

// Reproduce the old process reading a stale Free login before restarting on the same rollout.
async function legacyThread(home, state) {
  const client = connectAppServer({ executable, home, cwd: home, env });
  try {
    await client.initialize();
    const { thread } = await client.rpc('thread/start', {
      model, modelProvider: provider, cwd: home, approvalPolicy: 'never', sandbox: 'read-only',
    });
    await send(client, state, thread.id, false);
    return thread.id;
  } finally {
    await client.close();
  }
}

async function exercise(client, state, home, { selected, cached, enabled, saved }) {
  await client.initialize();
  const catalog = await client.rpc('model/list', { includeHidden: true });
  assert.ok(catalog.data.some(item => item.model === model && item.inputModalities.includes('image')));
  const options = plan => ({
    model, modelProvider: provider, cwd: home, config: settings[plan], approvalPolicy: 'never', sandbox: 'read-only',
  });
  const available = plan => enabled !== false && plan === 'plus';
  const { thread } = saved
    ? await client.rpc('thread/resume', { ...options(selected), threadId: saved, excludeTurns: true })
    : await client.rpc('thread/start', options(selected));
  if (saved) assert.equal(thread.id, saved);
  await send(client, state, thread.id, available(selected));
  const other = selected === 'free' ? 'plus' : 'free';
  const independent = await client.rpc('thread/fork', { ...options(other), threadId: thread.id });
  assert.notEqual(independent.thread.id, thread.id);
  await send(client, state, independent.thread.id, available(other));
  for (const plan of [other, selected]) {
    await rejoin(client, thread.id, options(plan));
    await send(client, state, thread.id, available(plan));
  }
  // A denial by the image service must remain visible even when the model turn succeeds.
  state.deny = true;
  await send(client, state, independent.thread.id, available(other));
  console.log('PASS', { cached, selected, enabled: enabled ?? 'default', upgraded: !!saved, sameThreadSwitches: 2 });
}

async function run(root, fixture, scenario) {
  const home = await mkdtemp(join(root, 'home-'));
  const login = auth(scenario.cached);
  const text = config('http://127.0.0.1:' + fixture.server.address().port + '/codex-gui/v1', scenario.enabled);
  await writeFile(join(home, 'auth.json'), login);
  await writeFile(join(home, 'config.toml'), text);
  fixture.state.deny = false;
  const saved = scenario.upgrade ? await legacyThread(home, fixture.state) : undefined;
  const client = connectAppServer({ executable, home, cwd: home, env, overrides: settings.overrides });
  try {
    await exercise(client, fixture.state, home, { ...scenario, saved });
  } finally {
    await client.close();
  }
  assert.equal(await readFile(join(home, 'auth.json'), 'utf8'), login);
  assert.equal(await readFile(join(home, 'config.toml'), 'utf8'), text);
}

const root = await mkdtemp(join(tmpdir(), 'agenthub-image-plan-'));
try {
  const fixture = loopback(bundledCatalog(root));
  fixture.server.listen(0, '127.0.0.1');
  await once(fixture.server, 'listening');
  try {
    await run(root, fixture, { cached: 'free', selected: 'plus' });
    await run(root, fixture, { cached: 'free', selected: 'plus', enabled: true, upgrade: true });
    await run(root, fixture, { cached: 'plus', selected: 'free', enabled: true });
    await run(root, fixture, { cached: 'free', selected: 'plus', enabled: false });
  } finally {
    fixture.server.closeAllConnections();
    await new Promise(resolveClose => fixture.server.close(resolveClose));
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 30 });
}
