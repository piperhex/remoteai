// Uses a debug desktop helper and the isolated runtime prepared by test-cli-gui-accounts.mjs.
// Both the model endpoint and the project device are loopback fixtures. Never use real credentials.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { access, cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createWorker } from './cli-gui-acp-process.mjs';

const engine = process.argv[2] ?? 'claude';
assert.ok(['claude', 'gemini'].includes(engine));
const gemini = engine === 'gemini';
const plan = process.argv[3] === 'plan';
assert.ok(gemini || !plan);
// The optional Rust test owns a disposable checkout and communicates through stdio.
const native = process.argv[3] === '--native-checkout';
const report = native ? console.error : console.log;
const windows = process.platform === 'win32';
const desktop = fileURLToPath(new URL('../', import.meta.url));
const temp = resolve(desktop, '../../.codex-tmp/');
const runtime = join(temp, 'cli-gui-accounts/runtime');
await access(join(runtime, 'remoteai-ready.json'));
const command = resolve(desktop, 'src-tauri/target/debug', windows ? 'csw.exe' : 'csw');
await access(command);
const root = join(temp, gemini ? 'cli-gui-project-gemini' : 'cli-gui-project');
await mkdir(root, { recursive: true });
try { await access(join(root, 'runtime/remoteai-ready.json')); }
catch { await cp(runtime, join(root, 'runtime'), { recursive: true }); }
const home = join(root, 'home');
const hash = text => createHash('sha256').update(text).digest('hex');
const id = hash(windows ? home.replaceAll('\\', '/').toLowerCase() : home);
const token = randomUUID();
const grant = randomUUID();
const deviceId = randomUUID();
const directory = windows ? '/home/other/project' : 'F:\\work\\project';
const cwd = 'remoteai-project://' + deviceId + '/' + directory;
const save = (name, value) => writeFile(join(root, name), JSON.stringify(value));
for (const directory of [home, join(root, 'homes'), join(root, 'projects')]) {
  await mkdir(directory, { recursive: true });
}
await save('homes/' + id + '.json', { home, token, enabled: true });
await save('projects/' + grant + '.json', { generation: hash(token), home: id, read_only: plan,
  target: { deviceId, cwd: directory, identity: { baseUrl: 'https://fixture.invalid', userId: 'fixture' } } });

const calls = [];
const tools = [];
const prefix = gemini ? 'mcp_remoteai_project_' : 'mcp__remoteai_project__';
const toolName = prefix + 'project_list';
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const file = 'src/note.md';
const edits = [
  { name: 'project_list', args: {}, reply: { cwd: directory, platform: 'windows', entries: ['src'] } },
  { name: 'project_read', args: { path: file }, reply: { path: file, revision: 'before', text: 'old note' } },
  { name: 'project_edit', args: { path: file, revision: 'before', oldText: 'old note', text: 'new note' },
    reply: { path: file, revision: 'after', size: 8 } },
  { name: 'project_write', args: { path: 'src/new.md', text: 'another file' },
    reply: { path: 'src/new.md', revision: 'created', size: 12 } },
  { name: 'project_execute', args: { command: 'git diff' },
    reply: { data: { stdout: '-old note\\n+new note', stderr: '', exitCode: 0, timedOut: false } } },
  { name: 'browser_list', args: {}, reply: { browsers: [
    { name: 'Paused Chrome', status: { paused: true } },
    { name: 'Project Chrome', browserId: 'project', status: { paused: false } },
  ] } },
  { name: 'browser_screenshot', args: { browserId: 'project', tabId: 5 }, reply: { tabId: 5 } },
  { name: 'project_read', args: { path: file }, reply: { path: file, revision: 'after', text: 'new note' } },
];
const steps = plan ? [edits[0], edits[1], edits[1]] : edits;
let pending = [];
let received;
const reader = native ? createInterface({ input: process.stdin }) : undefined;
const replies = reader?.[Symbol.asyncIterator]();

async function projectResult(step) {
  if (!replies || step.name.startsWith('browser_')) return step.reply;
  process.stdout.write(JSON.stringify({ name: step.name, arguments: step.args }) + '\n');
  const reply = JSON.parse((await replies.next()).value);
  if (step.name === 'project_read') {
    assert.equal(reply.text, step.reply.text);
    if (tools.length === 2) edits[2].args.revision = reply.revision;
  }
  return reply;
}

async function handle(request, response) {
  let text = ''; for await (const chunk of request) text += chunk;
  const body = text && JSON.parse(text);
  response.setHeader('content-type', 'application/json');
  if (request.url === '/api/v1/agent-project') {
    assert.equal(request.headers.authorization, token);
    assert.equal(request.headers['x-csw-home'], id);
    assert.equal(body.grant, grant);
    const expected = steps[tools.length];
    assert.equal(body.name, expected.name);
    assert.deepEqual(body.arguments, expected.args);
    tools.push(body);
    const reply = await projectResult(expected);
    const text = JSON.stringify({ ...reply, marker: 'project-fixture-' + tools.length });
    const content = [{ type: 'text', text }];
    if (expected.name === 'browser_screenshot') content.push({ type: 'image', mimeType: 'image/png', data: png });
    response.end(JSON.stringify({ result: { isError: false, content } }));
    return;
  }
  if (request.headers.authorization !== 'Bearer test-gui-account') { response.writeHead(401).end(); return; }
  if (request.url === '/v1/cli-models') {
    response.end(JSON.stringify({ models: [{ slug: 'remoteai-test-model', display_name: 'Test model',
      visibility: 'list', default_reasoning_level: 'high',
      supported_reasoning_levels: [{ effort: 'high', description: 'High' }] }] }));
    return;
  }
  if (request.url !== '/v1/messages') { response.writeHead(404).end(); return; }
  const names = (body.tools ?? []).map(tool => tool.name);
  const hasTool = names.includes(toolName);
  calls.push({ body, names });
  const use = hasTool && pending.shift();
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const events = [
    { type: 'message_start', message: { id: 'msg_' + calls.length, type: 'message',
      role: 'assistant', model: body.model,
      content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: use
      ? { type: 'tool_use', id: 'toolu_' + calls.length, name: prefix + use.name, input: {} }
      : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: use
      ? { type: 'input_json_delta', partial_json: JSON.stringify(use.args) }
      : { type: 'text_delta', text: 'Project routing verified.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: use ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 8 } },
    { type: 'message_stop' },
  ];
  for (const event of events) response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  response.end();
}
const server = createServer((request, response) => {
  void handle(request, response).catch(error => { received = error; response.writeHead(500).end(); });
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
await save('endpoint.json', { port: server.address().port });
const options = { root, host: join(desktop, 'src-tauri/resources/cli-gui/host.mjs'),
  executable: windows ? join(desktop, 'src-tauri/resources/desktop-service/node.exe') : process.execPath,
  requestTimeoutMs: 90_000, env: { ...process.env, CSW_REMOTE_COMMAND_TEST_ROOT: root,
    REMOTEAI_GUI_PROXY_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
    REMOTEAI_GUI_PROXY_TOKEN: 'test-gui-account' } };
let worker = createWorker(options);
const request = input => worker.request({ engine, ...input });

async function approve(session, permission) {
  const choice = permission.actions.find(item => item.behavior === 'allow');
  const name = steps[tools.length].name;
  assert.ok(choice && permission.title.includes(name));
  if (gemini) {
    assert.deepEqual(permission.actions.map(action => action.id), ['proceed_once', 'cancel']);
    if (name === 'project_edit') {
      await assert.rejects(request({ action: 'approve', id: session, permissionId: permission.id,
        actionId: 'proceed_always_server' }), /invalidRequest/u);
    }
  }
  if (name === 'project_edit') assert.equal(permission.description, file + '\n- old note\n+ new note');
  if (name === 'project_write') assert.equal(permission.description, 'src/new.md\n+ another file');
  if (name === 'project_execute') assert.equal(permission.description, 'git diff');
  await request({ action: 'approve', id: session, permissionId: permission.id, actionId: choice.id });
}

function verifyModel(before, text) {
  const sent = calls.slice(before).find(call => call.names.includes(toolName)
    && JSON.stringify(call.body.messages).includes(text));
  assert.ok(sent, 'Expected a model request with the project helper through the isolated account proxy');
  if (plan) assert.deepEqual([...sent.names].sort(), [toolName, prefix + 'project_read']);
  else assert.ok(sent.names.includes(prefix + 'browser_list'));
  if (gemini) {
    assert.ok(calls.every(call => call.names.every(name => name.startsWith(prefix))));
    assert.ok(sent.body.system.includes('Only use the remoteai_project tools'));
    assert.ok(!JSON.stringify(sent.body).includes(grant));
  }
  assert.ok(!sent.names.some(name => ['Bash', 'PowerShell', 'Edit', 'Read', 'Write', 'Agent'].includes(name)));
  assert.ok(JSON.stringify(sent.body.messages).includes(file));
  assert.ok(!JSON.stringify(sent.body.messages).includes(deviceId));
}

function verifyHistory(entries) {
  assert.ok(entries.some(entry => entry.tool === 'read' && entry.title === file));
  const changes = entries.flatMap(entry => entry.changes ?? []);
  if (plan) {
    assert.deepEqual(changes, []);
    assert.ok(!entries.some(entry => entry.tool === 'shell'));
    return;
  }
  assert.ok(entries.some(entry => entry.tool === 'shell' && entry.title === 'git diff' && entry.exitCode === 0));
  assert.equal(changes.find(entry => entry.path === file)?.diff, '@@ @@\n-old note\n+new note');
  assert.ok(changes.some(entry => entry.path === 'src/new.md'));
}

async function turn(session, count) {
  const text = 'Inspect the selected project ' + count;
  const before = calls.length;
  const previous = tools.length;
  pending = count === 1 ? steps.slice(0, -1) : steps.slice(-1);
  const end = previous + pending.length;
  await request({ action: 'send', id: session, text, messageId: randomUUID(),
    attachments: [{ kind: 'file', name: 'note.md', path: cwd + '/' + file }] });
  const approved = new Set();
  let completed;
  for (let attempt = 0; attempt < 90; attempt++) {
    await delay(1000);
    if (received) throw received;
    const history = await request({ action: 'read', id: session });
    assert.equal(history.session.cwd, cwd);
    const permission = history.session.permissions[0];
    if (permission && !approved.has(permission.id)) {
      await approve(session, permission);
      approved.add(permission.id);
    }
    const error = history.entries.find(item => item.role === 'error');
    if (error) throw new Error(error.text);
    if (history.session.status !== 'running' && history.entries.filter(item => item.role === 'assistant'
      && item.text.includes('Project routing verified.')).length >= count) { completed = history; break; }
  }
  verifyModel(before, text);
  assert.ok(completed, 'Expected a completed turn');
  assert.equal(tools.length, end);
  assert.equal(approved.size, end - previous);
  for (let index = previous + 1; index <= end; index++) {
    assert.ok(calls.slice(before).some(call =>
      JSON.stringify(call.body.messages).includes('project-fixture-' + index)));
  }
  if (!plan && count === 1) {
    assert.ok(calls.some(call => JSON.stringify(call.body.messages).includes(png)), 'Missing browser screenshot');
  }
  verifyHistory(completed.entries.filter(entry => entry.role === 'tool'));
  report('Verified project turn', count, 'approvals', approved.size);
}

try {
  const status = await request({ action: 'status' });
  assert.equal(status.status, 'ready');
  const spaces = join(root, 'workspaces');
  await mkdir(spaces, { recursive: true });
  const before = new Set(await readdir(spaces));
  const session = await request({ action: 'create', cwd, model: 'remoteai-test-model', effort: 'high',
    ...(plan && { mode: 'plan' }), projectLaunch: { command, argument: '--remote-project-mcp=' + grant } });
  assert.equal(session.cwd, cwd);
  const created = (await readdir(spaces)).filter(name => !before.has(name));
  assert.equal(created.length, 1);
  assert.match(created[0], /^chat-[a-z0-9]{6}$/iu);
  const local = join(spaces, created[0], 'src');
  await mkdir(local);
  await writeFile(join(local, 'note.md'), 'agent copy', { flag: 'wx' });
  await turn(session.id, 1);
  await worker.close();
  worker = createWorker(options);
  await turn(session.id, 2);
  await request({ action: 'archive', id: session.id });
  assert.deepEqual(await readdir(local), ['note.md']);
  assert.equal(await readFile(join(local, 'note.md'), 'utf8'), 'agent copy');
  report(engine, plan ? 'plan' : 'default', 'project session and restart verified.');
} finally {
  reader?.close();
  await worker.close();
  server.close();
}
