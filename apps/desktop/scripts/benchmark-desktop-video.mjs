// Windows-safe component benchmark. Only synthetic pixels and an in-memory localhost page are used.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const baseline = process.argv[2];
const size = process.argv[3] ?? '640x360';
if (!/^\d{3,4}x\d{3,4}$/.test(size)) throw Error('Pass WIDTHxHEIGHT');
if (baseline && !/^[a-f0-9]{7,40}$/.test(baseline)) throw Error('Expected a baseline commit hash');

function scrolling() {
  const [w, h] = size.split('x').map(Number);
  const source = `testsrc2=size=${w}x${h * 2}:rate=60,crop=${w}:${h}:0:mod(n*8\\,${h})[desktop];`
    + 'color=size=200x120:color=navy:rate=60,drawbox=w=200:h=20:color=silver:t=fill[window];'
    + '[desktop][window]overlay=x=(W-w)*(1+sin(t*4))/2:y=(H-h)*(1+cos(t*3))/2';
  const video = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', source, '-frames:v', '181',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-tune', 'zerolatency', '-b:v', '8M',
    '-profile:v', 'baseline', '-x264-params', 'aud=1:keyint=46:min-keyint=46:scenecut=0:repeat-headers=1',
    '-f', 'h264', '-'], { windowsHide: true, maxBuffer: 50_000_000 });
  const indices = [];
  for (let i = 0; i < video.length; i++) {
    if (video.readUInt8(i) !== 9 || i < 4 || video.readUInt32BE(i - 4) !== 1) continue;
    indices.push(i - 4);
  }
  if (indices.length !== 181) throw Error('Invalid fixture boundaries');
  return indices.map((start, i) => video.subarray(start, indices[i + 1]).toString('base64'));
}

async function bundle(revision) {
  const result = await build({ bundle: true, write: false, stdin: { resolveDir: root, contents: `
    import { NativeRtcMedia } from './apps/desktop/src/nativeRtc/media';
    import { observeDesktopVideo } from './shared/remote-desktop/presentation';
    window.fixture = { NativeRtcMedia, observeDesktopVideo };
  ` }, plugins: revision ? [{ name: 'baseline', setup(context) {
    context.onLoad({ filter: /nativeRtc[\\/].*\.ts$/ }, ({ path }) => ({
      contents: execFileSync('git', ['show', revision + ':' + relative(root, path).replaceAll('\\', '/')],
        { cwd: resolve(root), encoding: 'utf8', windowsHide: true }), loader: 'ts',
    }));
  } }] : [] });
  return result.outputFiles[0].text;
}

async function measure({ frames, burst }) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { NativeRtcMedia, observeDesktopVideo } = window.fixture;
  let requests = 0;
  const video = document.createElement('video');
  video.autoplay = true;
  video.muted = true;
  document.body.append(video);
  const source = await NativeRtcMedia.create(() => {
    video.srcObject = source.stream;
    void video.play();
  }, () => requests++);
  const detach = observeDesktopVideo(video, source.stream);
  const samples = [];
  const record = (_, meta) => {
    samples.push({ time: performance.now(), count: meta.presentedFrames });
    video.requestVideoFrameCallback(record);
  };
  video.requestVideoFrameCallback(record);
  const send = index => source.receive({ kind: 'media', codec: 'video/H264', keyframe: !(index % 46),
    sampleRate: 90000, timestamp: Math.round(index * 1e6 / 60) }, frames[index]);
  // Attach the track before the measured reference frame. Generator writes can precede autoplay.
  const opened = performance.now();
  source.receive({ kind: 'media', codec: 'video/H264', keyframe: true, sampleRate: 90000,
    timestamp: -16667 }, frames[0]);
  await sleep(100);
  const firstMs = samples.length ? +(samples[0].time - opened).toFixed(1) : null;
  send(0);
  for (let i = 0; i < 200 && !samples.length; i++) await sleep(10);
  if (!samples.length) throw Error('First frame unavailable ' + JSON.stringify([source.stats(), video.readyState]));
  await sleep(50);
  const decodedBefore = source.stats().framesDecoded;
  const start = performance.now();
  samples.splice(0, samples.length - 1);
  const first = samples[0].count;
  samples[0].time = start;
  const total = burst ? 45 : 179;
  for (let i = 1; i <= total; i++) {
    if (i > burst) await sleep(burst ? 15 : Math.max(1, start + 1000 * i / 60 - performance.now()));
    send(i);
  }
  await sleep(100);
  const stats = source.stats();
  const last = samples.at(-1);
  const gaps = samples.slice(1).map(({ time }, i) => time - samples[i].time);
  const activeDuration = performance.now() - start;
  const activeGap = Math.max(0, ...gaps, performance.now() - last.time - 100);
  const gaps250 = gaps.filter(ms => ms > 250).length + Number(performance.now() - last.time - 100 > 250);
  if (burst) {
    send(46);
    await sleep(65);
  }
  await sleep(500);
  const before = samples.length;
  const changed = performance.now();
  send(burst ? 47 : 180);
  await sleep(200);
  const idleMs = samples[before]?.time - changed;
  const result = { burst, firstMs, decoded: stats.framesDecoded - decodedBefore, total, presented: last.count - first,
    fps: +((last.count - first) * 1000 / activeDuration).toFixed(1),
    longestMs: +activeGap.toFixed(1), gaps250, requests, resets: stats.decoderResets,
    queueMs: stats.decoderQueueMaxMs, idleMs: Number.isFinite(idleMs) ? +idleMs.toFixed(1) : null };
  detach?.();
  source.close();
  video.remove();
  return result;
}

const data = scrolling();
const server = createServer((_, response) => response.end('<!doctype html><body></body>'));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch(testBrowserLaunchOptions({ headless: true }));
try {
  console.log('Windows component fixture', browser.version(), size);
  for (const revision of [baseline, 'working'].filter(Boolean)) {
    const page = await browser.newPage();
    page.on('pageerror', error => console.error(error.message));
    page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.addScriptTag({ content: await bundle(revision === 'working' ? undefined : revision) });
    await page.evaluate(encoded => {
      window.framesData = encoded.map(x => Uint8Array.from(atob(x), c => c.charCodeAt(0)));
    }, data);
    await page.addScriptTag({ content: 'window.measure=' + measure.toString() });
    for (const burst of [1, 6, 10, 20, 32, 0]) {
      const row = await page.evaluate(burst => window.measure({ frames: window.framesData, burst }), burst);
      console.log(revision, JSON.stringify(row));
      if (revision === 'working' && (row.decoded !== row.total || row.resets || row.idleMs === null
        || !row.presented || row.gaps250 || row.firstMs === null)) {
        process.exitCode = 1;
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
