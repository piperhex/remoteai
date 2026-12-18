// Run a real Codex app-server against a loopback provider. No account, image or external service is needed.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connectAppServer } from './fixtures/codex-app-server-client.mjs';
import { guiContextCatalog } from './fixtures/gui-context-catalog.mjs';

assert.ok(process.argv[2], 'Pass the Codex executable path');
const home = await mkdtemp(join(tmpdir(), 'agenthub-image-test-'));
const catalog = join(home, 'catalog.json');
const fixture = guiContextCatalog(null);
const textOnly = process.argv.includes('--text-only');
const disabled = process.argv.includes('--disabled');
const routed = process.argv.includes('--routed-input');
const expectTool = !textOnly && !disabled;
if (!textOnly && !routed) fixture.models[0].input_modalities = ['text', 'image'];
const routedTag = '"agenthub-input-fixture"';
let acceptedImage = false;
let advertised = false;
const images = [];
let requests = 0;

function model(response, body) {
  const id = `response-${++requests}`;
  if (requests === 1) acceptedImage = body.input.some(item =>
    Array.isArray(item.content) && item.content.some(part => part.type === 'input_image'));
  if (requests === 1) advertised = JSON.stringify(body.tools).includes('image_gen');
  const codeMode = body.tools?.some(tool => tool.name === 'exec' || tool.name === 'functions');
  const call = codeMode ? {
    type: 'custom_tool_call', namespace: 'functions', name: 'exec',
    input: 'const r=await tools.image_gen__imagegen({prompt:"fixture"});generatedImage(r)',
  } : {
    type: 'function_call', namespace: 'image_gen', name: 'imagegen', arguments: '{"prompt":"fixture"}',
  };
  const item = requests === 1 && expectTool ? { ...call, id: 'image-call', call_id: 'fixture-call' } :
    { type: 'message', id: 'answer', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] };
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const emit = value => response.write(`data: ${JSON.stringify(value)}\n\n`);
  emit({ type: 'response.created', response: { id } });
  emit({ type: 'response.output_item.added', output_index: 0, item });
  emit({ type: 'response.output_item.done', output_index: 0, item });
  emit({ type: 'response.completed', response: { id, output: [item],
    usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 } } });
  response.end();
}

const server = createServer(async (request, response) => {
  if (routed && request.method === 'GET' && request.url.includes('/models?')) {
    const etag = fixture.models[0].input_modalities.includes('image') ? routedTag : '"fixture-text"';
    return response.writeHead(200, { 'Content-Type': 'application/json', ETag: etag }).end(JSON.stringify(fixture));
  }
  if (request.method !== 'POST') return response.writeHead(404).end();
  let raw = '';
  for await (const chunk of request) raw += chunk;
  if (request.url.endsWith('/images/generations')) {
    images.push({ turn: request.headers['x-codex-image-turn-id'], model: JSON.parse(raw).model });
    return response.writeHead(403, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: { message: 'fixture access denied' } }));
  }
  if (request.url.endsWith('/responses')) return model(response, JSON.parse(raw));
  response.writeHead(404).end();
});

async function setImageInput(client, enabled) {
  fixture.models[0].input_modalities = enabled ? ['text', 'image'] : ['text'];
  const path = join(home, 'models_cache.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  if (!enabled) {
    // AgentHub uses the CLI's saved ETag to undo only its own synthetic capability.
    assert.equal(saved.etag, routedTag);
    assert.deepEqual(saved.models[0].input_modalities, ['text', 'image']);
    saved.models[0].input_modalities = ['text'];
    saved.etag = null;
  }
  await writeFile(path, JSON.stringify({ ...saved, fetched_at: '2000-01-01T00:00:00Z' }));
  const refreshed = await client.rpc('model/list', { limit: 1 });
  assert.deepEqual(refreshed.data?.[0]?.inputModalities, fixture.models[0].input_modalities);
}

async function run(client) {
  await client.initialize();
  const catalog = await client.rpc('model/list', { includeHidden: true });
  assert.deepEqual(catalog.data?.[0]?.inputModalities, fixture.models[0].input_modalities);
  if (routed) await setImageInput(client, true);
  const { thread } = await client.rpc('thread/start', { cwd: home, approvalPolicy: 'never', sandbox: 'read-only' });
  const input = [{ type: 'text', text: 'Generate an image for the fixture', text_elements: [] }];
  if (routed) input.push({ type: 'image', url: 'data:image/png;base64,'
    + 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' });
  const { turn } = await client.rpc('turn/start', { threadId: thread.id, input });
  const done = await client.waitFor(event => event.method === 'turn/completed' && event.params.turn.id === turn.id);
  assert.equal(done.params.turn.status, 'completed', done.params.turn.error?.message);
  assert.equal(acceptedImage, routed, 'The enabled route should preserve an attached image');
  assert.equal(advertised, expectTool, 'Unexpected image tool visibility in the model request');
  if (!expectTool) {
    assert.equal(images.length, 0);
    console.log({ textOnly, disabled, advertised });
    return;
  }
  assert.equal(images.length, 1, 'Expected one image request to the loopback provider');
  assert.equal(images[0].turn, turn.id, 'The proxy must receive the app-server turn ID');
  const failed = client.events.find(event => event.method === 'item/completed'
    && event.params.item.type === 'imageGeneration' && event.params.turnId === turn.id);
  assert.equal(failed?.params.item.status, 'failed');
  if (routed) await setImageInput(client, false);
  console.log({ acceptedImage, model: images[0].model, turn: done.params.turn.status, image: failed.params.item.status,
    hasErrorMessage: Boolean(failed.params.item.failure?.message) });
}

server.listen(0, '127.0.0.1');
await once(server, 'listening');
let client;
try {
  await writeFile(catalog, JSON.stringify(fixture));
  const dynamicCatalog = 'model_catalog_url = "http://127.0.0.1:' + server.address().port + '/codex-gui/v1/models"';
  const staticCatalog = 'model_catalog_json = ' + JSON.stringify(catalog.replaceAll('\\', '/'));
  await writeFile(join(home, 'config.toml'), `model = "${fixture.models[0].slug}"
${routed ? '' : staticCatalog}
model_provider = "codex-switch-gui"
approval_policy = "never"
[features]
image_generation = ${!disabled}
api_key_model_discovery = ${routed}
[model_providers.codex-switch-gui]
name = "GUI fixture"
${routed ? dynamicCatalog : ''}
experimental_bearer_token = "fixture-token"
base_url = "http://127.0.0.1:${server.address().port}/codex-gui/v1"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
http_headers = { "x-openai-actor-authorization" = "Bearer fixture" }
`);
  client = connectAppServer({ executable: resolve(process.argv[2]), home, cwd: tmpdir(),
    env: { OPENAI_API_KEY: '', CODEX_API_KEY: '' } });
  await run(client);
} catch (error) {
  // Preserve the CLI assertion even if a Windows file lock delays temporary directory cleanup.
  console.error(error);
  process.exitCode = 1;
} finally {
  await client?.close();
  server.closeAllConnections();
  server.close();
  // The Windows app-server may retain its workspace directory briefly after the launcher exits.
  await rm(home, { recursive: true, force: true, maxRetries: 30 });
}
