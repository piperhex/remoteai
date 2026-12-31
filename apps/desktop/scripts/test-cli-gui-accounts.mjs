import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorker } from './cli-gui-acp-process.mjs';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const root = resolve(desktop, process.env.CLI_GUI_TEST_ROOT || '../../.codex-tmp/cli-gui-accounts');
await mkdir(root, { recursive: true });
const calls = [];
let delayedTurn;
const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const imageUrl = `data:image/png;base64,${imageData}`;
const proxy = createServer(async (request, response) => {
  if (request.headers.authorization !== 'Bearer test-gui-account') { response.writeHead(401).end(); return; }
  if (request.url === '/v1/cli-models') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ models: [{ slug: 'remoteai-test-model', display_name: 'Internal account model',
      visibility: 'list', default_reasoning_level: 'high', supported_reasoning_levels: [{ effort: 'high', description: 'High' }] }] }));
    return;
  }
  let text = ''; for await (const chunk of request) text += chunk;
  const body = JSON.parse(text); calls.push(body);
  if (request.url !== '/v1/messages') { response.writeHead(404).end(); return; }
  console.log('GUI model request', body.model, body.messages?.length);
  if (delayedTurn && JSON.stringify(body.messages).includes(delayedTurn.prompt)) await delayedTurn.ready;
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const events = [
    { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: body.model,
      content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Remote AI account route verified.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } },
    { type: 'message_stop' },
  ];
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
});
await new Promise(resolveListen => proxy.listen(0, '127.0.0.1', resolveListen));
const executable = process.platform === 'win32'
  ? resolve(desktop, 'src-tauri/resources/desktop-service/node.exe') : process.execPath;
const workerOptions = { executable, host: resolve(desktop, 'src-tauri/resources/cli-gui/host.mjs'), root,
  requestTimeoutMs: 90_000, env: { ...process.env,
    REMOTEAI_GUI_PROXY_URL: `http://127.0.0.1:${proxy.address().port}/v1`, REMOTEAI_GUI_PROXY_TOKEN: 'test-gui-account' },
};
let worker = createWorker(workerOptions);
const request = input => worker.request(input);

async function waitForTurn(target, text) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const history = await request({ ...target, action: 'read' });
    const index = history.entries.findIndex(item => item.role === 'user' && item.text === text);
    if (index >= 0 && history.session.status !== 'running' && history.entries.slice(index + 1)
      .some(entry => entry.role === 'assistant' && entry.text.includes('account route verified.'))) return history;
    if (history.entries.some(entry => entry.role === 'error')) throw new Error(JSON.stringify(history));
    await delay(1000);
  }
  throw new Error(`${target.engine} did not finish the handoff`);
}

async function verifyFirstClaudeTurn() {
  const engine = 'claude';
  const { id } = await request({ engine, action: 'create', cwd: root, model: 'remoteai-test-model', effort: 'high' });
  const target = { engine, id };
  const prompt = 'Initial ' + crypto.randomUUID();
  const replacement = 'Revised while running ' + crypto.randomUUID();
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  delayedTurn = { prompt, ready };
  const timeout = setTimeout(release, 45_000);
  try {
    await request({ ...target, action: 'send', text: prompt, messageId: crypto.randomUUID() });
    for (let i = 0; i < 100 && !calls.some(call => JSON.stringify(call.messages).includes(prompt)); i++) {
      await delay(250);
    }
    assert.ok(calls.some(call => JSON.stringify(call.messages).includes(prompt)));
    await request({ ...target, action: 'setMode', mode: 'acceptEdits' });
    const live = await request({ ...target, action: 'read' });
    assert.equal(live.session.status, 'running');
    assert.equal(live.session.currentMode, 'acceptEdits');
    const targetMessageId = live.entries.find(item => item.role === 'user').messageId;
    const result = await request({ ...target, action: 'editMessage', targetMessageId,
      text: replacement, messageId: crypto.randomUUID(), images: [imageUrl] });
    assert.ok(result.ok);
  } finally {
    clearTimeout(timeout);
    delayedTurn = undefined;
    release();
  }
  const history = await waitForTurn(target, replacement);
  assert.equal(history.session.currentMode, 'acceptEdits');
  const users = history.entries.filter(item => item.role === 'user');
  assert.deepEqual(users.map(item => item.text), [replacement]);
  assert.equal(await request({ ...target, action: 'image', source: users[0].images[0] }), imageUrl);
  const active = calls.map(call => JSON.stringify(call.messages)).find(data => data.includes(replacement));
  assert.ok(active);
  assert.equal(active.includes(prompt), false, 'The replaced text must not reach Claude again');
  assert.ok(active.includes(imageData), 'The new image must reach Claude');
  const text = 'Edited first prompt ' + crypto.randomUUID();
  const before = calls.length;
  const targetMessageId = users[0].messageId;
  const result = await request({ ...target, action: 'editMessage', targetMessageId, text,
    messageId: crypto.randomUUID() });
  assert.ok(result.ok);
  const updated = await waitForTurn(target, text);
  assert.equal(updated.session.currentMode, 'acceptEdits');
  assert.deepEqual(updated.entries.filter(item => item.role === 'user').map(item => item.text), [text]);
  const sent = calls.slice(before).map(call => JSON.stringify(call.messages)).find(data => data.includes(text));
  assert.ok(sent && !sent.includes(prompt) && !sent.includes(replacement) && !sent.includes(imageData));
  await request({ ...target, action: 'archive' });
  console.log('Claude live mode change, in-flight edit with image and first message re-edit passed.');
}

async function verifyClaudeControls(id, history, attachments) {
  const target = { engine: 'claude', id };
  const users = history.entries.filter(item => item.role === 'user');
  assert.equal(users.length, 2);
  assert.ok(users[1].messageId);
  await request({ ...target, action: 'setMode', mode: 'acceptEdits' });
  assert.equal((await request({ ...target, action: 'read' })).session.currentMode, 'acceptEdits');
  const edit = { ...target, action: 'editMessage', targetMessageId: users[1].messageId, attachments,
    text: 'Replacement ' + crypto.randomUUID(), messageId: crypto.randomUUID() };
  const before = calls.length;
  await request(edit);
  const updated = await waitForTurn(target, edit.text);
  const prompts = updated.entries.filter(entry => entry.role === 'user');
  assert.deepEqual(prompts.map(entry => entry.text), [users[0].text, edit.text]);
  assert.deepEqual(prompts[1].attachments, attachments);
  const sent = calls.slice(before).map(call => JSON.stringify(call.messages)).find(data => data.includes(edit.text));
  assert.ok(sent && !sent.includes(users[1].text) && sent.includes(attachments[0].name));
  assert.equal(await readFile(attachments[0].path, 'utf8'), 'Agent Hub local file verification.');
  await worker.close(); worker = createWorker(workerOptions);
  const restored = await request({ ...target, action: 'read' });
  assert.equal(restored.session.currentMode, 'acceptEdits');
  assert.deepEqual(restored.entries.filter(entry => entry.role === 'user').map(entry => entry.text),
    [users[0].text, edit.text]);
  assert.equal((await request({ ...target, action: 'catalog', cwd: restored.session.cwd })).currentMode, 'acceptEdits');
  await request({ ...target, action: 'setMode', mode: 'default' });
  assert.equal((await request({ ...target, action: 'read' })).session.currentMode, 'default');
  const latest = restored.entries.filter(entry => entry.role === 'user').at(-1);
  const text = 'Edited after restart ' + crypto.randomUUID();
  await request({ ...target, action: 'editMessage', targetMessageId: latest.messageId, text,
    messageId: crypto.randomUUID() });
  const again = await waitForTurn(target, text);
  const updatedTexts = again.entries.filter(entry => entry.role === 'user').map(entry => entry.text);
  assert.deepEqual(updatedTexts, [users[0].text, text]);
  console.log('Claude replacement, retained file, mode changes and re-edit after restart passed.');
}

async function verifySwitching() {
  const rootSession = { engine: 'codex', id: crypto.randomUUID() };
  let source = rootSession;
  const targets = new Map();
  let revision = 0;
  for (const engine of ['claude', 'gemini', 'claude']) {
    const native = targets.get(engine) ?? await request({ engine, action: 'create', cwd: root,
      model: 'remoteai-test-model', effort: 'high' });
    const target = { engine, id: native.id };
    targets.set(engine, target);
    const link = await request({ action: 'switchThread', engine, source, target, revision,
      ...(source.engine === 'codex' && { codexTurnId: 'seed' }) });
    revision = link.segments.length;
    const text = 'Continue ' + revision;
    const marker = crypto.randomUUID();
    const context = '<codex_gui_conversation_context>' + JSON.stringify({ kind: 'agentHubHistory',
      messages: [{ role: 'assistant', text: marker }] }) + '</codex_gui_conversation_context>';
    const before = calls.length;
    await request({ ...target, action: 'send', text, context, revision, messageId: crypto.randomUUID() });
    const result = await waitForTurn(target, text);
    assert.ok(calls.slice(before).some(call => JSON.stringify(call.messages).includes(marker)));
    assert.ok(!JSON.stringify(result.entries).includes(marker));
    assert.equal(result.entries.findLast(item => item.role === 'user').ordinal, revision === 4 ? 2 : 1);
    source = target;
  }
  await worker.close(); worker = createWorker(workerOptions);
  const links = await request({ engine: 'claude', action: 'threadLinks' });
  const link = links.find(value => value.sessions.codex === rootSession.id);
  assert.deepEqual(link.segments, [{ engine: 'codex', through: 'seed' }, { engine: 'claude', through: 1 },
    { engine: 'gemini', through: 1 }, { engine: 'claude' }]);
  for (const target of targets.values()) {
    const restored = await request({ ...target, action: 'read' });
    assert.ok(!JSON.stringify(restored.entries).includes('agentHubHistory'));
    await request({ ...target, action: 'archive' });
  }
  console.log('Official CLI context transfer, return to native session and restart continuity passed.');
}

async function openNewProject(engine) {
  const cwd = resolve(root, engine + ' project ' + crypto.randomUUID());
  await mkdir(cwd);
  const query = { engine, action: 'syncList', archived: false, projects: true };
  const initial = await request(query);
  assert.equal(initial.kind, 'snapshot');
  const session = await request({ engine, action: 'create', cwd, model: 'remoteai-test-model', effort: 'high' });
  assert.equal(session.cwd, cwd);
  return { session, verify: async () => {
    const delta = await request({ ...query, checkpoint: initial.checkpoint });
    assert.equal(delta.kind, 'changes');
    const fresh = await request({ ...query, compact: true });
    assert.equal(fresh.kind, 'snapshot');
    for (const rows of [delta.upserts, fresh.entries]) {
      const projects = rows.filter(row => row.kind === 'project' && row.key === 'project:' + cwd);
      assert.equal(projects.length, 1, engine + ' must publish the new project exactly once');
      assert.ok(rows.some(row => row.kind === 'session' && row.value.id === session.id && row.value.cwd === cwd));
    }
    console.log('New project visible in live and reconnected directories:', engine);
  } };
}

try {
  for (const engine of ['claude', 'gemini']) {
    let status = await request({ engine, action: 'status' });
    if (status.status !== 'ready') {
      console.log('Installing official CLI:', engine);
      await request({ engine, action: 'install' });
      const deadline = Date.now() + 12 * 60_000;
      do {
        if (Date.now() > deadline) throw new Error('Installation deadline exceeded');
        await delay(3000); status = await request({ engine, action: 'status' });
      } while (status.status === 'installing');
    }
    assert.equal(status.status, 'ready', JSON.stringify(status));
    console.log('Official CLI ready:', engine, status.cliVersion);
    const catalog = await request({ engine, action: 'catalog', cwd: root });
    assert.equal(catalog.status, 'ready', JSON.stringify(catalog));
    assert.equal(catalog.models[0].id, 'remoteai-test-model');
    if (engine === 'claude') await verifyFirstClaudeTurn();
    const { session, verify } = await openNewProject(engine);
    const before = calls.length;
    const text = '';
    await request({ engine, action: 'send', id: session.id, text,
      messageId: crypto.randomUUID(), images: [imageUrl] });
    let history;
    for (let attempt = 0; attempt < 120; attempt++) {
      history = await request({ engine, action: 'read', id: session.id });
      if (history.entries.some(entry => entry.text.includes('Remote AI account route verified.'))) break;
      if (history.entries.some(entry => entry.role === 'error')) throw new Error(JSON.stringify(history));
      await delay(1000);
    }
    assert.ok(calls.length > before, `${engine} must use the GUI account route`);
    assert.ok(history.entries.some(entry => entry.text.includes('Remote AI account route verified.')), JSON.stringify(history));
    assert.equal(history.session.model, 'remoteai-test-model');
    await verify();
    assert.ok(calls.slice(before).some(call => call.messages?.some(message => Array.isArray(message.content)
      && message.content.some(block => block.type === 'image' && block.source?.media_type === 'image/png'
        && block.source?.data === imageData))), `${engine} must deliver image bytes to the model route`);
    const source = history.entries.find(entry => entry.role === 'user' && entry.images?.length)?.images[0];
    assert.ok(source, `${engine} must retain image history`);
    assert.equal(await request({ engine, action: 'image', id: session.id, source }), imageUrl);
    const note = resolve(session.cwd, 'fixture-' + engine + '.md');
    await writeFile(note, 'Agent Hub local file verification.');
    const attachments = [{ kind: 'file', name: 'fixture-' + engine + '.md', path: note }];
    const queued = 'Queued ' + crypto.randomUUID();
    await request({ engine, action: 'send', id: session.id, text: queued, attachments,
      messageId: crypto.randomUUID(), enqueue: true });
    const delivered = await waitForTurn({ engine, id: session.id }, queued);
    assert.deepEqual(delivered.entries.find(item => item.text === queued).attachments, attachments);
    assert.ok(calls.slice(before).some(call => JSON.stringify(call.messages).includes(attachments[0].name)));
    if (engine === 'claude') await verifyClaudeControls(session.id, delivered, attachments);
    await request({ engine, action: 'archive', id: session.id });
    await worker.close(); worker = createWorker(workerOptions);
    const restored = await request({ engine, action: 'read', id: session.id });
    const restoredMessage = restored.entries.find(entry => entry.role === 'user' && entry.images?.length);
    assert.equal(restoredMessage?.text, text, `${engine} must preserve image-only and text/image history after restart`);
    assert.equal(await request({ engine, action: 'image', id: session.id, source: restoredMessage.images[0] }), imageUrl);
    console.log('Official CLI + internal account bridge + image bytes + restart history passed:', engine);
  }
  await verifySwitching();
  if (process.argv[2]) {
    const { testAgentHub } = await import('./fixtures/agent-hub-switch.mjs');
    await testAgentHub({ executable: process.argv[2], request, calls, waitForTurn,
      restart: async () => { await worker.close(); worker = createWorker(workerOptions); } });
  }
} finally {
  await worker.close();
  await new Promise(resolveClose => proxy.close(resolveClose));
}
