import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { connectLoopbackAppServer } from '../../../../scripts/fixtures/codex-app-server-client.mjs';
import { guiContextCatalog } from '../../../../scripts/fixtures/gui-context-catalog.mjs';

const desktop = fileURLToPath(new URL('../../', import.meta.url));

async function hubClient(root) {
  const outfile = join(root, 'hub.mjs');
  await build({ bundle: true, platform: 'node', target: 'node20', format: 'esm', outfile,
    tsconfig: join(desktop, 'tsconfig.i18n.json'), stdin: { resolveDir: resolve(desktop, '../../shared'), contents: [
      "export { CliController } from './cli-gui/controller';",
      "export { conversationThread } from './cli-gui/threadTimeline';",
      "export { visibleUserContent } from './chat/conversationContext';",
      "export { localProjectPaths, remoteProjectChoices } from './cli-gui/projectChoices';",
      "export { projectIdentity } from './chat/projectPaths';",
      "export { emptySidebar } from './remote-chat/sidebar';",
    ].join('\n') } });
  return import(pathToFileURL(outfile).href);
}

function localResponses(requests) {
  return createServer(async (request, response) => {
    if (request.url !== '/v1/responses') { response.writeHead(404).end(); return; }
    const parts = [];
    for await (const piece of request) parts.push(piece);
    requests.push(JSON.parse(Buffer.concat(parts).toString('utf8')));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = event => response.write('data: ' + JSON.stringify(event) + '\n\n');
    const id = 'response-' + requests.length;
    const item = { type: 'message', id: 'message-' + requests.length, role: 'assistant',
      content: [{ type: 'output_text', text: 'Agent Hub Codex fixture reply.' }] };
    emit({ type: 'response.created', response: { id } });
    emit({ type: 'response.output_item.added', output_index: 0, item });
    emit({ type: 'response.output_item.done', output_index: 0, item });
    emit({ type: 'response.completed', response: { id, output: [item],
      usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 } } });
    response.end();
  });
}

async function until(read, label) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await read()) return;
    await delay(250);
  }
  throw new Error('Timed out waiting for ' + label);
}

/** Real CLI processes, a fresh Codex home, the production AgentHub controller and two loopback model fixtures. */
export async function testAgentHub({ executable, request, calls, waitForTurn, restart }) {
  const root = await mkdtemp(join(tmpdir(), 'agenthub-processes-'));
  const home = join(root, 'home');
  const cwd = join(root, 'project');
  const codexCalls = [];
  const server = localResponses(codexCalls);
  let client;
  try {
    await mkdir(home);
    await mkdir(cwd);
    const { CliController, conversationThread, visibleUserContent,
      localProjectPaths, remoteProjectChoices, emptySidebar, projectIdentity } = await hubClient(root);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const catalog = join(home, 'models.json');
    await writeFile(catalog, JSON.stringify(guiContextCatalog(null)));
    await writeFile(join(home, 'config.toml'), [
      'model = "gpt-5.4"', 'model_provider = "fixture"', 'approval_policy = "never"',
      'model_catalog_json = ' + JSON.stringify(catalog.replaceAll('\\', '/')),
      '[model_providers.fixture]', 'name = "fixture"',
      'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
      'wire_api = "responses"', 'requires_openai_auth = false', 'supports_websockets = false',
    ].join('\n'));
    const connect = async () => {
      client = connectLoopbackAppServer({ executable: resolve(executable), home, cwd });
      await client.initialize();
    };
    await connect();
    let { thread } = await client.rpc('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only' });
    const threadId = thread.id;
    const readCodex = async () => {
      thread = (await client.rpc('thread/read', { threadId, includeTurns: true })).thread;
    };
    const host = {
      selected: () => threadId, create: async () => assert.fail('Must reuse the original Codex thread'),
      get thread() { return thread; },
      async send({ text }, context) {
        const input = [{ type: 'text', text: context ? text + '\n' + context : text, text_elements: [] }];
        const { turn } = await client.rpc('turn/start', { threadId, input });
        const done = await client.waitFor(event => event.method === 'turn/completed'
          && event.params.turn.id === turn.id);
        assert.equal(done.params.turn.status, 'completed', JSON.stringify(done.params.turn.error));
        await readCodex();
        return true;
      },
    };
    const transport = { request, subscribe: () => () => {} };
    const open = async () => {
      const controller = new CliController(transport);
      await controller.refresh();
      controller.followCodex(threadId, cwd, false);
      await until(() => !controller.getSnapshot().loading, 'history');
      return controller;
    };
    const messages = ['Seed-' + crypto.randomUUID()];
    await host.send({ text: messages[0] });
    const hub = await open();
    const verifyProject = async controller => {
      const { data: threads } = await client.rpc('thread/list', { archived: false });
      assert.ok(threads.some(row => row.id === threadId), 'Codex must list the newly started project conversation');
      const state = { threads, archived: false, projects: [], pinnedProjects: [], projectOverrides: {},
        sidebar: emptySidebar() };
      const local = localProjectPaths(state, controller.getSnapshot());
      const remote = remoteProjectChoices(state, controller.getSnapshot(), []).map(project => project.cwd);
      for (const paths of [local, remote]) {
        assert.equal(paths.filter(path => projectIdentity(path) === projectIdentity(cwd)).length, 1);
      }
    };
    await verifyProject(hub);
    const visible = controller => {
      const { links, history, companion } = controller.getSnapshot();
      const link = links.find(item => item.sessions.codex === threadId);
      const result = conversationThread({ link, codex: thread, history, companion });
      assert.equal(result.id, threadId);
      return result.turns.flatMap(turn => turn.items.filter(item => item.type === 'userMessage')
        .map(item => visibleUserContent(item.content).map(part => part.text).join('')));
    };
    for (const engine of ['claude', 'gemini', 'codex', 'gemini', 'claude', 'codex']) {
      hub.chooseEngine(engine);
      assert.equal(hub.getSnapshot().engine, engine, 'Previous turn must be settled');
      await until(() => engine === 'codex' || hub.getSnapshot().catalog?.status === 'ready', 'model catalog');
      const before = engine === 'codex' ? codexCalls.length : calls.length;
      const text = 'Continue-' + crypto.randomUUID();
      const sent = await hub.submit({ text, access: 'read-only' }, host);
      assert.ok(sent, engine + ' failed to send: ' + hub.getSnapshot().error);
      if (engine !== 'codex') {
        const { id } = hub.getSnapshot().selected;
        await waitForTurn({ engine, id }, text);
        await hub.refresh(true);
      }
      const payloads = (engine === 'codex' ? codexCalls : calls).slice(before);
      assert.ok(payloads.some(payload => JSON.stringify(payload).includes(messages.at(-1))),
        engine + ' did not receive the preceding user message');
      messages.push(text);
      assert.deepEqual(visible(hub), messages);
      console.log('Agent Hub process handoff passed:', engine, messages.length);
    }
    const link = hub.getSnapshot().links.find(item => item.sessions.codex === threadId);
    assert.equal(link.segments.length, 7);
    await restart();
    await client.close();
    await connect();
    await client.rpc('thread/resume', { threadId });
    await readCodex();
    const reopened = await open();
    assert.deepEqual(visible(reopened), messages);
    await verifyProject(reopened);
    console.log('Codex project visible in local and remote project choices before and after restart.');
    for (const engine of ['claude', 'gemini']) await request({ action: 'archive', engine, id: link.sessions[engine] });
    console.log('PASS all six real CLI transitions and a cold restart with one ordered transcript.');
  } finally {
    await client?.close();
    server.closeAllConnections();
    server.close();
    assert.match(relative(tmpdir(), root), /^agenthub-processes-[^\\/]+$/);
    await rm(root, { force: true, recursive: true, maxRetries: 6, retryDelay: 400 });
  }
}
