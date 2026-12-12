import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { createInterface } from 'node:readline';
const run = promisify(execFile);
const lab = resolve('.artifacts/desktop-perf');
const reports = resolve(lab, 'phone-fix');
mkdirSync(reports, { recursive: true });
const pkg = 'com.codexswitch.mobile.rtchztest';
const port = 18796;
const serial = process.env.ANDROID_SERIAL;
if (!serial) throw Error('Select phone');
const adb = async (...args) =>
  (await run('adb', ['-s', serial, ...args], { windowsHide: true, maxBuffer: 8e6, timeout: 10000 })).stdout.trim();
const shell = (...args) => adb('shell', ...args);
const [exe, ...plan] = process.argv.slice(2);
const servers = JSON.parse(process.env.RTC_FIXTURE_ICE || '[]');
if (!exe || !plan.length) throw Error('Expected test executable and height-fps-label cases');
if (
  servers.length &&
  (servers.length !== 1 ||
    servers[0].urls?.length !== 1 ||
    servers[0].urls[0] !== 'turn:127.0.0.1:33479?transport=tcp')
)
  throw Error('Only local test relay is supported');
const reverse = [];
async function map(from, to = from) {
  if ((await adb('reverse', '--list')).split('\n').some((x) => x.split(/\s+/)[1] === 'tcp:' + from))
    throw Error('used port');
  await adb('reverse', '--no-rebind', 'tcp:' + from, 'tcp:' + to);
  reverse.push(from);
}
async function findLayer() {
  const entries = (await shell('dumpsys', 'SurfaceFlinger', '--list'))
    .split('\n')
    .filter((x) => x.includes(pkg) && x.includes('SurfaceView') && !x.includes('Background'));
  return entries
    .map((line) =>
      line
        .trim()
        .replace(/^RequestedLayerState\{/, '')
        .replace(/(#\d+).*/, '$1'),
    )
    .sort((a, b) => Number(b.includes('BLAST')) - Number(a.includes('BLAST')));
}
async function layerTiming(state, previous) {
  if (!state.layer) state.layers = (await findLayer()).filter((name) => !previous.has(name));
  const names = state.layer ? [state.layer] : state.layers;
  for (const name of names) {
    if (!name.includes(pkg) || !/^[a-zA-Z0-9. /()\[\]#_-]+$/.test(name)) continue;
    const data = await shell("dumpsys SurfaceFlinger --latency '" + name + "'");
    const lines = data.split('\n');
    const refresh = Math.round(1e9 / Number(lines.shift()));
    if (refresh > 0 && refresh < 300) state.screen.push(refresh);
    const times = lines
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter((row) => row.length === 3 && row[1] > 0 && row[1] < 9e18);
    if (times.length > 0) {
      state.layer = name;
      for (const row of times) state.rows.set(row[1], row);
      break;
    }
  }
}
const fmt = (x) => (Number.isFinite(x) ? Number(x.toFixed(2)) : null);
function metrics(state) {
  const rows = Array.from(state.rows.values()).sort((a, b) => a[1] - b[1]);
  const fps = (data) => fmt(((data.length - 1) * 1e9) / (data.at(-1) - data[0]));
  const actual = rows.map((x) => x[1]).filter((x) => x >= rows[0][1] + 1.5e9);
  const gaps = actual.slice(1).map((x, i) => (x - actual[i]) / 1e6);
  const samples = state.samples.filter((x) => x.framesDecoded > 0);
  const first = samples[Math.min(2, samples.length - 1)],
    last = state.samples.at(-1);
  const rate = (key) =>
    first ? fmt(((last[key] - first[key]) * 1000) / (last.elapsedMs - first.elapsedMs)) : null;
  const lastChange = samples.find((x) => x.framesDecoded === last.framesDecoded);
  const tailMs = lastChange ? last.elapsedMs - lastChange.elapsedMs : null;
  const steady = state.sender.slice(-10);
  return {
    resolution: [last?.frameWidth, last?.frameHeight],
    received: rate('framesReceived'),
    firstDecodedSampleMs: samples[0]?.controllerMs,
    lastSenderFps: fmt(steady.reduce((sum, x) => sum + x.sentFps, 0) / steady.length),
    lastSenderMbps: fmt(steady.reduce((sum, x) => sum + x.actual, 0) / steady.length / 1e6),
    decoded: rate('framesDecoded'),
    dropped: last?.framesDropped,
    lost: last?.packetsLost,
    decoder: last?.decoderImplementation,
    screenHz: [...new Set(state.screen)],
    sfFrames: actual.length,
    presented: fps(actual),
    maxMs: fmt(Math.max(...gaps)),
    gaps250: gaps.filter((x) => x > 250).length,
    tailMs,
  };
}
const duration = Number(process.env.RTC_PHONE_DURATION ?? 17000);
const selector = 'remote_desktop::stream::phone_test::stream_pattern';

async function sender(state, width) {
  const env = {
    ...process.env,
    RTC_PHONE_PATTERNS: resolve(lab, state.multiSlice ? 'phone-sliced' : 'phone-patterns'),
    RTC_PHONE_FPS: String(state.fps),
    RTC_PHONE_WIDTH: String(width),
  };
  const child = spawn(exe, [selector, '--exact', '--ignored', '--nocapture'], { env, windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  child.stdin.on('error', () => {});
  child.stderr.resume();
  const closed = new Promise((resolve) => child.once('exit', resolve));
  const close = async () => {
    child.stdin.end('stop\n');
    const timer = setTimeout(() => child.kill(), 3000);
    await closed;
    clearTimeout(timer);
  };
  try {
    const sdp = await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(Error('No offer')), 10000);
      child.once('error', fail);
      lines.on('line', (line) => {
        if (!line.startsWith('PHONE ')) return;
        const item = JSON.parse(line.slice(6));
        if (item.sdp) {
          clearTimeout(timer);
          ok(item.sdp);
          return;
        }
        state.sender.push(item);
      });
      child.once('exit', () => {
        clearTimeout(timer);
        fail(Error('No peer'));
      });
    });
    return { close, sdp, send: (text) => child.stdin.write(text + '\n') };
  } catch (error) {
    await close();
    throw error;
  }
}

function controller(state, engine) {
  let answered = false;
  let origin;
  return createServer(async (req, res) => {
    try {
      if (req.headers.origin || req.headers.host !== '127.0.0.1:' + port) throw Error('local only');
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/offer' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            sdp: engine.host.sdp,
            fps: state.fps,
            width: engine.width,
            baseline: state.baseline,
            iceServers: servers,
          }),
        );
        return;
      }
      let raw = '';
      for await (const c of req) {
        raw += c;
        if (raw.length > 150000) throw Error('oversize');
      }
      const data = JSON.parse(raw);
      if (req.url === '/answer' && !answered) {
        origin ??= Date.now();
        answered = true;
        state.candidates = [...data.sdp.matchAll(/ typ (host|relay|srflx)/g)].map((m) => m[1]);
        engine.host.send(JSON.stringify(data.sdp));
      } else if (req.url === '/sample') {
        state.samples.push({ ...data, controllerMs: Date.now() - origin });
        if (state.samples.length % 3 === 1)
          console.log(
            state.tag,
            'ms/decoded/fps',
            data.elapsedMs,
            data.framesDecoded,
            data.framesPerSecond,
            'loss',
            data.packetsLost,
            'RTT',
            data.currentRoundTripTime,
          );
      } else if (req.url === '/settings') {
        const { action, settings } = data;
        if (settings.quality !== 'clear' || settings.fps !== state.fps || state.actions.length >= 2)
          throw Error('settings');
        state.actions.push({ action, ms: state.samples.at(-1).controllerMs });
        console.log(state.tag, action, state.actions.at(-1).ms);
        engine.width = 1920;
        if (action === 'limit') engine.host.send('limit');
        else if (action === 'reconnect') {
          await engine.host.close();
          engine.host = await sender(state, 1920);
          answered = false;
        }
      } else if (req.url === '/error') {
        state.errors.push('viewer');
      }
      res.end('{}');
    } catch {
      state.errors.push('control');
      res.writeHead(500);
      res.end('{}');
    }
  });
}

async function measure(task) {
  const [size, rate, trial] = task.split('-');
  if (!/^(1080|1440)-(60|120)-[a-z0-9]+$/.test(task)) throw Error('Expected height-fps-label');
  const tag = (servers.length ? 'turn-tcp' : 'lan') + '-' + task;
  const width = size === '1080' ? 1920 : 2560;
  const state = {
    tag,
    fps: Number(rate),
    baseline: trial.startsWith('before'),
    multiSlice: width === 1920 && trial.includes('multi'),
    sender: [],
    samples: [],
    screen: [],
    rows: new Map(),
    errors: [],
    actions: [],
  };
  console.log(tag, 'opening');
  const engine = { host: await sender(state, width), width };
  const server = controller(state, engine);
  let started = false;
  try {
    await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
    // SurfaceFlinger may retain 127 records for a previous RTCView after its process exited.
    const previous = new Set(await findLayer());
    const launch = await shell('am', 'start', '-n', pkg + '/com.codexswitch.mobile.MainActivity');
    if (launch.includes('Error')) throw Error('start ' + launch.slice(0, 100));
    started = true;
    const start = Date.now();
    let firstFrame;
    while (Date.now() - start < duration + 15000 && !state.errors.length) {
      if (state.samples.some((x) => x.framesDecoded > 0)) firstFrame ??= Date.now();
      if (firstFrame && Date.now() - firstFrame > duration) break;
      if (!firstFrame && Date.now() - start > (state.baseline ? 13600 : 25000)) break;
      await layerTiming(state, previous);
      await sleep(410);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    await engine.host.close();
    if (started) await shell('am', 'force-stop', pkg);
    const summary = metrics(state);
    console.log(tag, summary, state.errors);
    writeFileSync(
      resolve(reports, tag + '.json'),
      JSON.stringify({ ...state, rows: [...state.rows.values()], summary }, null, 2),
    );
  }
  const last = state.samples.at(-1);
  const route = servers.length ? 'relay' : 'host';
  if (state.errors.length || !last || last.local !== route || last.remote !== route) throw Error('Fixture failed');
  return last.framesDecoded > 0 && metrics(state).presented > 0;
}

try {
  if (!(await shell('pm', 'path', pkg)).includes('/base.apk')) throw Error('missing dedicated fixture');
  await map(port);
  if (servers.length) await map(33479);
  for (const task of plan) {
    const ok = await measure(task);
    if (!ok && !task.includes('-before')) process.exitCode = 1;
  }
} finally {
  for (const from of reverse) await adb('reverse', '--remove', 'tcp:' + from);
}
