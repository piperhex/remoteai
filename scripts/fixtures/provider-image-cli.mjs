// Invoked by the Rust proxy fixture with a temporary home, dummy token and loopback listener.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connectAppServer } from './codex-app-server-client.mjs';
import { guiContextCatalog } from './gui-context-catalog.mjs';

const [, , home, base, model] = process.argv;
const executable = process.env.REMOTEAI_IMAGE_TEST_CODEX;
const token = process.env.REMOTEAI_TEST_PROXY_TOKEN;
assert.ok(executable && token && home && model);
assert.equal(new URL(base).hostname, '127.0.0.1');
const catalog = guiContextCatalog(null);
Object.assign(catalog.models[0], { slug: model, display_name: model, input_modalities: ['text', 'image'] });
const catalogPath = join(home, 'models.json');
await writeFile(catalogPath, JSON.stringify(catalog));
await writeFile(join(home, 'config.toml'), `model = ${JSON.stringify(model)}
model_provider = "fixture"
model_catalog_json = ${JSON.stringify(catalogPath.replaceAll('\\', '/'))}
approval_policy = "never"
check_for_update_on_startup = false
[model_providers.fixture]
name = "Loopback"
base_url = ${JSON.stringify(base)}
experimental_bearer_token = ${JSON.stringify(token)}
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
`);
const image = async size => {
  const source = new URL(`../../apps/desktop/src-tauri/icons/${size}x${size}.png`, import.meta.url);
  return 'data:image/png;base64,' + (await readFile(source)).toString('base64');
};
const userImage = await image(32);
const toolImage = await image(128);
const options = { model, modelProvider: 'fixture', sandbox: 'read-only', cwd: home };
const env = { OPENAI_API_KEY: '', CODEX_API_KEY: '', OPENAI_BASE_URL: '', NO_PROXY: '127.0.0.1,localhost',
  HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1' };

async function turn(client, threadId, text, { withImage, withTool } = {}) {
  const input = [{ type: 'text', text }];
  if (withImage) input.push({ type: 'image', url: userImage });
  const { turn } = await client.rpc('turn/start', { threadId, input });
  if (withTool) {
    const call = await client.waitFor(e => e.method === 'item/tool/call');
    client.respond(call.id, { success: true, contentItems: [{ type: 'inputImage', imageUrl: toolImage }] });
  }
  const event = await client.waitFor(e => e.method === 'turn/completed' && e.params.turn.id === turn.id);
  assert.equal(event.params.turn.status, 'completed', JSON.stringify(event.params.turn.error));
}

let threadId;
for (const resume of [false, true]) {
  const client = connectAppServer({ executable, home, cwd: home, env });
  try {
    await client.initialize();
    if (resume) {
      const { thread } = await client.rpc('thread/resume', { ...options, threadId });
      assert.equal(thread.id, threadId);
      assert.ok(JSON.stringify(thread.turns).includes(userImage), 'local preview must retain the original image');
      await turn(client, threadId, 'Read both images again.');
    } else {
      const { thread } = await client.rpc('thread/start', { ...options, dynamicTools: [{
        name: 'picture_fixture', description: 'Return the second picture.',
        inputSchema: { type: 'object', properties: {} },
      }] });
      threadId = thread.id;
      await turn(client, threadId, 'Read this image.', { withImage: true });
      await turn(client, threadId, 'Check the picture tool too.', { withTool: true });
    }
  } finally {
    await client.close();
  }
}
