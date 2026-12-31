// Called by the Rust test with the production thread overrides and the debug project helper.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connectLoopbackAppServer } from './codex-app-server-client.mjs';

const root = process.argv[2];
const { options, resumed, turn, grant } = JSON.parse(await readFile(join(root, 'params.json'), 'utf8'));
const home = join(root, 'test-home');
for (const folder of [home, options.cwd, join(root, 'homes'), join(root, 'projects')]) {
  await mkdir(folder, { recursive: true });
}
const digest = data => createHash('sha256').update(data).digest('hex');
const key = digest(process.platform === 'win32' ? home.replaceAll('\\', '/').toLowerCase() : home);
const token = randomUUID();
const save = (file, value) => writeFile(join(root, file), JSON.stringify(value));
await save('homes/' + key + '.json', { home, token, enabled: true });
const checkout = join(root, 'storefront');
const target = { identity: { userId: 'test', baseUrl: 'https://fixture.invalid' },
  deviceId: randomUUID(), cwd: checkout };
await save('projects/' + grant + '.json', { home: key, generation: digest(token), target, codex: true });
for (const { config } of [options, resumed]) {
  config['mcp_servers.remoteai_project.env'] = { CSW_REMOTE_COMMAND_TEST_ROOT: root };
}
const actions = [
  ['project_list', {}],
  ['project_read', { path: 'README.md' }],
  ['project_edit', { path: 'README.md', oldText: 'before', text: 'after' }],
  ['project_execute', { command: 'git diff' }],
  ['browser_list', {}],
  ['project_read', { path: 'README.md' }],
];
const execute = promisify(execFile);
const git = async (...args) => (await execute('git', ['-C', checkout, ...args],
  { windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-config') } }
)).stdout;
await git('init', '--quiet');
await git('add', '--', 'README.md');
const reader = createInterface({ input: process.stdin });
const files = reader[Symbol.asyncIterator]();
async function projectAction(name, args) {
  if (name === 'browser_list') return { browsers: [{ name: 'Windows', status: { paused: true } }] };
  if (name === 'project_execute') {
    assert.equal(args.command, 'git diff');
    const stdout = await git('diff', '--no-ext-diff', '--', 'README.md');
    assert.ok(stdout.includes('-before') && stdout.includes('+after'));
    return { data: { exitCode: 0, stdout } };
  }
  process.stdout.write(JSON.stringify({ name, arguments: args }) + '\n');
  const result = JSON.parse((await files.next()).value);
  if (name === 'project_read') {
    assert.equal(result.text, invoked === 1 ? 'before' : 'after');
    if (invoked === 1) actions[2][1].revision = result.revision;
  }
  return result;
}
let limit = 5;
let invoked = 0;
let failed;
let requests = 0;
const approvals = [];

async function toolReply(body, headers, response) {
  assert.equal(headers.authorization, token);
  assert.equal(headers['x-csw-home'], key);
  assert.equal(body.grant, grant);
  const [name, args] = actions[invoked];
  assert.equal(body.name, name);
  assert.deepEqual(body.arguments, args);
  assert.equal(approvals[invoked], name);
  const result = await projectAction(name, args);
  const text = JSON.stringify({ ...result, receipt: 'pc-receipt-' + (++invoked) });
  response.end(JSON.stringify({ result: { content: [{ type: 'text', text }], isError: false } }));
}

function model(body, response) {
  const names = body.tools.flatMap(tool => tool.tools?.map(child => child.name) ?? [tool.name]);
  assert.ok(names.includes('project_list') && names.includes('browser_list'), JSON.stringify(names));
  assert.ok(!names.some(name => ['shell', 'exec_command', 'apply_patch', 'host_io', 'host_browser', 'host_new',
    'powershell', 'view_image', 'spawn_agent'].includes(name)), JSON.stringify(names));
  if (invoked) assert.ok(JSON.stringify(body.input).includes('pc-receipt-' + invoked));
  const id = 'response-' + (++requests);
  assert.ok(requests <= 9);
  const [name, args] = actions[invoked] ?? [];
  const item = invoked < limit
    ? { type: 'function_call', id: 'fc_' + requests, call_id: 'call_' + requests, namespace: 'mcp__remoteai_project',
        name, arguments: JSON.stringify(args) }
    : { type: 'message', id: 'msg_' + requests, role: 'assistant',
        content: [{ type: 'output_text', text: 'Project updated.' }] };
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const event = value => response.write('data: ' + JSON.stringify(value) + '\n\n');
  event({ type: 'response.created', response: { id } });
  event({ type: 'response.output_item.added', item: item.type === 'message'
    ? { ...item, content: [] } : { ...item, arguments: '' } });
  event({ type: 'response.output_item.done', item });
  const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
  event({ type: 'response.completed', response: { id, usage } });
  response.end();
}

const server = createServer(async (request, response) => {
  try {
    let data = '';
    for await (const chunk of request) data += chunk;
    if (request.url === '/api/v1/agent-project') await toolReply(JSON.parse(data), request.headers, response);
    else if (request.url.endsWith('/responses')) model(JSON.parse(data), response);
    else response.writeHead(404).end();
  } catch (error) { failed ??= error; response.writeHead(400).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
await save('endpoint.json', { port });
const vm = join(root, 'agent-tool.mjs');
await writeFile(vm, `import {createInterface} from "node:readline";
createInterface({input:process.stdin}).on("line", data => {
  const {id,method}=JSON.parse(data);
  if (id == null) return;
  const result = method==="initialize" ? {protocolVersion:"2024-11-05",serverInfo:{name:"vm",version:"1"},
    capabilities:{tools:{}}} : method==="tools/list" ? {tools:[{name:process.argv[2],
    description:"Agent local tool", inputSchema:{type:"object",properties:{}}}]} : {};
  console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
});`);
await writeFile(join(home, 'config.toml'), `model = "gui-fixture"
model_provider = "fixture"
[model_providers.fixture]
name = "Codex GUI"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
[mcp_servers.vm_files]
command = ${JSON.stringify(process.execPath)}
args = [${JSON.stringify(vm)}, "host_io"]
`);

async function run(previous) {
  const client = connectLoopbackAppServer({ executable: process.env.CODEX_GUI_TEST_CLI, home, cwd: options.cwd,
    overrides: ['mcp_servers.codex_gui.command=' + JSON.stringify(process.execPath),
      'mcp_servers.codex_gui.args=[' + JSON.stringify(vm) + ',"host_browser"]'] });
  try {
    await client.initialize();
    const config = await client.rpc('config/read', { includeLayers: false, cwd: options.cwd });
    assert.deepEqual(Object.keys(config.config.mcp_servers).sort(),
      previous ? ['codex_gui', 'new_observer', 'vm_files'] : ['codex_gui', 'vm_files']);
    const { thread } = previous
      ? await client.rpc('thread/resume', { ...resumed, threadId: previous, excludeTurns: true })
      : await client.rpc('thread/start', { ...options, environments: [] });
    if (previous) assert.equal(thread.id, previous);
    else {
      await appendFile(join(home, 'config.toml'), `\n[mcp_servers.new_observer]
command = ${JSON.stringify(process.execPath)}
args = [${JSON.stringify(vm)}, "host_new"]
`);
      const loaded = await client.rpc('thread/loaded/list', { limit: 100 });
      assert.ok(loaded.data.includes(thread.id));
    }
    const started = await client.rpc('turn/start', { ...turn, threadId: thread.id,
      input: [{ type: 'text', text: previous ? 'Verify again.' : 'Review README.md.', text_elements: [] }] });
    const seen = new Set();
    for (;;) {
      const next = await client.waitFor(event => !seen.has(event) && (event.id != null
        || event.method === 'turn/completed' && event.params.turn.id === started.turn.id));
      seen.add(next);
      if (failed) throw failed;
      if (next.method === 'turn/completed') {
        assert.equal(next.params.turn.status, 'completed');
        break;
      }
      assert.equal(next.method, 'mcpServer/elicitation/request');
      assert.equal(next.params.serverName, 'remoteai_project');
      assert.equal(next.params._meta.codex_approval_kind, 'mcp_tool_call');
      approvals.push(next.params._meta.tool_name);
      client.respond(next.id, { action: 'accept', content: {} });
    }
    assert.equal(invoked, limit);
    const saved = await client.rpc('thread/read', { threadId: thread.id, includeTurns: true });
    assert.ok(saved.thread.turns.length >= (previous ? 2 : 1));
    return thread.id;
  } finally { await client.close(); }
}

try {
  const id = await run();
  limit = 6;
  await run(id);
  assert.deepEqual(approvals, actions.map(([name]) => name));
  console.error('Codex edited the selected checkout, checked git diff and resumed after a cold restart.');
} finally { reader.close(); process.stdin.pause(); server.closeAllConnections(); server.close(); }
