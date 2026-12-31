// Opt-in Windows/NVIDIA comparison using a synthetic BGRA surface, never a live desktop.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { prepareDesktopVideoRuntime } from './prepare-remote-desktop-runtime.mjs';
import { writeScrollText } from '../apps/desktop/scripts/native-rtc-benchmark/text-patterns.mjs';

const runtime = resolve('apps/desktop/src-tauri/resources/remote-desktop/runtime');
const fixture = resolve('.codex-tmp/remote-desktop-runtime/native-build/Release/desktop-roi-fixture.exe');
const options = { windowsHide: true, maxBuffer: 48 * 1024 * 1024, timeout: 60_000 };
const frames = 60, width = 800, height = 224, left = 1728, top = 928, size = width * height;
const outside = 400;
const kbps = Number(process.argv[2] ?? 1800);
const samples = process.argv[3] ? resolve(process.argv[3]) : undefined;

function ffmpeg(args, input, cwd) {
  return execFileSync(join(runtime, 'ffmpeg.exe'), ['-hide_banner', '-loglevel', 'error', ...args],
    { ...options, input, cwd });
}

function makeSource(directory) {
  writeScrollText(directory);
  const columns = [20, 860, 1736].map(x =>
    "drawtext=fontfile='C\\:/Windows/Fonts/msyh.ttc':textfile=scroll.txt:fontsize=17:" +
    `line_spacing=9:fontcolor=0x1a2031:x=${x}:y=10`);
  const image = ffmpeg(['-f', 'lavfi', '-i', 'color=c=0xf8f8f8:s=2560x1860',
    '-vf', ['format=bgra', ...columns].join(','), '-frames:v', '1', '-f', 'rawvideo', '-'], undefined, directory);
  assert.equal(image.length, 2560 * 1860 * 4);
  const luma = ffmpeg(['-f', 'rawvideo', '-s', '2560x1860', '-pix_fmt', 'bgra', '-i', 'pipe:0',
    '-vf', `crop=${width}:1860:${left}:0,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,extractplanes=y`,
    '-f', 'rawvideo', '-'], image);
  assert.equal(luma.length, width * 1860);
  return { image, luma };
}

function unpack(bytes) {
  const packets = [];
  for (let at = 0; at < bytes.length;) {
    const length = bytes.readUInt32LE(at);
    at += 4;
    assert.ok(length > 0 && at + length <= bytes.length);
    packets.push(bytes.subarray(at, at + length));
    at += length;
  }
  assert.equal(packets.length, frames);
  return packets;
}

function verifyHeaders(codec, mode, first) {
  const hevc = codec === 'h265';
  const headers = spawnSync(join(runtime, 'ffmpeg.exe'), ['-hide_banner', '-loglevel', 'info',
    '-f', hevc ? 'hevc' : 'h264', '-i', 'pipe:0', '-c:v', 'copy', '-bsf:v', 'trace_headers',
    '-frames:v', '1', '-f', 'null', '-'], { ...options, input: first, encoding: 'utf8' });
  if (headers.error) throw headers.error;
  assert.equal(headers.status, 0, headers.stderr);
  // WebCodecs can buffer even I/P-only H.264 if its SPS omits the zero reorder limit.
  const restriction = hevc ? /sps_max_num_reorder_pics\[0\]\s+\d+ = 0\b/ : /max_num_reorder_frames\s+\d+ = 0\b/;
  assert.match(headers.stderr, restriction, `${codec}: decoder reordering must be explicitly disabled`);
  if (hevc && mode !== 'ffmpeg') {
    // NVENC consumes one delta per CTB. Verify the driver's actual grid from the bitstream.
    const min = headers.stderr.match(/log2_min_luma_coding_block_size_minus3\s+\d+ = (\d+)/);
    const diff = headers.stderr.match(/log2_diff_max_min_luma_coding_block_size\s+\d+ = (\d+)/);
    assert.ok(min && diff, 'Missing HEVC coding block size');
    assert.equal(2 ** (3 + Number(min[1]) + Number(diff[1])), 32, 'HEVC CTB and quality map must match');
  }
}

function quality(scene, reference, decoded, background) {
  const pairs = [];
  for (let i = 0; i < frames; ++i) {
    const shift = scene === 'redraw' ? (i * 37) % 420 : i * 7;
    const row = background ? outside + (scene === 'full' ? shift : 0) : top + shift;
    const at = (2 * i + Number(background)) * size;
    pairs.push(reference.subarray(row * width, row * width + size), decoded.subarray(at, at + size));
  }
  const crop = `crop=${width}:${height}:0`;
  const graph = `[0]split[a][b];[a]${crop}:0[ref];[b]${crop}:${height}[out];[ref][out]ssim=stats_file=-`;
  const stats = ffmpeg(['-f', 'rawvideo', '-s', `${width}x${height * 2}`, '-pix_fmt', 'gray', '-i', 'pipe:0',
    '-filter_complex', graph, '-f', 'null', '-'], Buffer.concat(pairs)).toString();
  const scores = [...stats.matchAll(/\bAll:([\d.]+)/g)].map(m => Number(m[1]));
  assert.equal(scores.length, frames);
  // Frame 0 is an unweighted recovery picture, excluded from moving text comparisons.
  const mean = scores.slice(1).reduce((a, b) => a + b, 0) / (frames - 1);
  return { mean, scores, pairs };
}

function measure(source, codec, scene, mode) {
  const env = { ...process.env, PATH: `${runtime};${process.env.PATH}` };
  const run = spawnSync(fixture, [codec, mode, scene, String(kbps)], { ...options, env, input: source.image });
  if (run.error) throw run.error;
  const log = run.stderr.toString();
  assert.equal(run.status, 0, log);
  assert.match(log, /encoder=(?:h264|hevc)_nvenc/);
  if (mode !== 'ffmpeg') assert.match(log, /roi=nvenc/);
  const packets = unpack(run.stdout);
  if (scene === 'scroll') verifyHeaders(codec, mode, packets[0]);
  const bitstream = Buffer.concat(packets);
  const regionFrames = Number(log.match(/regionFrames=(\d+)/)[1]);
  const disabled = kbps === 12_000 || (kbps === 600 && codec === 'h265');
  if (scene === 'full' || mode !== 'roi' || disabled) assert.equal(regionFrames, 0);
  else if (kbps === 1800) assert.equal(regionFrames, frames - 1);
  const crop = `crop=${width}:${height}:${left}`;
  const graph = `[0]split[a][b];[a]${crop}:${top}[focus];[b]${crop}:${outside}[bg];[focus][bg]vstack,extractplanes=y`;
  const decoded = ffmpeg(['-xerror', '-f', codec === 'h265' ? 'hevc' : 'h264', '-i', 'pipe:0',
    '-filter_complex', graph, '-fps_mode', 'passthrough',
    '-f', 'rawvideo', '-'], bitstream);
  assert.equal(decoded.length, 2 * size * frames);
  const { mean, scores, pairs } = quality(scene, source.luma, decoded, false);
  const background = quality(scene, source.luma, decoded, true);
  if (samples) {
    // The native WebRTC replay fixture locates access units by AUD, while
    // the helper already frames them by length. Preserve the encoded slices.
    if (mode !== 'neutral' && scene === 'scroll') {
      const format = codec === 'h265' ? 'hevc' : 'h264';
      const folder = join(samples, mode);
      mkdirSync(folder, { recursive: true });
      ffmpeg(['-n', '-f', format, '-i', 'pipe:0', '-c:v', 'copy', '-bsf:v', `${format}_metadata=aud=insert`,
        '-f', format, join(folder, `pattern.${codec}`)], bitstream);
    }
    const save = (frame, suffix) => ffmpeg(['-n', '-f', 'rawvideo', '-s', `${width}x${height}`, '-pix_fmt', 'gray',
      '-i', 'pipe:0', '-frames:v', '1', '-update', '1', join(samples, `${codec}-${scene}-${suffix}.png`)], frame);
    if (mode === 'ffmpeg') save(pairs[60], 'source');
    save(pairs[61], mode);
  }
  const metrics = { codec, scene, mode, kbps, frames, regionFrames, payloadBytes: bitstream.length,
    firstBytes: packets[0].length, actualKbps: bitstream.length * 8 / 2000,
    lumaSsim: mean, outsideSsim: background.mean, submitMedianMs: Number(log.match(/submitMedian=([\d.]+)/)[1]),
    submitP95Ms: Number(log.match(/submitP95=([\d.]+)/)[1]) };
  console.log(JSON.stringify(metrics));
  return { ...metrics, scores, outsideScores: background.scores, lengths: packets.map(p => p.length) };
}

await prepareDesktopVideoRuntime();
if (samples) {
  mkdirSync(dirname(samples), { recursive: true });
  mkdirSync(samples);
}
const directory = mkdtempSync(join(tmpdir(), 'remoteai-roi-'));
try {
  const source = makeSource(directory);
  const data = [];
  for (const codec of ['h264', 'h265']) {
    for (const scene of ['scroll', 'redraw', 'full']) {
      const group = ['ffmpeg', 'neutral', 'roi'].map(mode => measure(source, codec, scene, mode));
      data.push(...group);
      const [, neutral, weighted] = group;
      if (scene !== 'full' && kbps === 1800) {
        assert.ok(weighted.lumaSsim > neutral.lumaSsim, `${codec} ${scene}: no gain from regional QP deltas`);
      }
    }
  }
  if (samples) writeFileSync(join(samples, 'results.json'), JSON.stringify(data, null, 2) + '\n');
} finally {
  rmSync(join(directory, 'scroll.txt'), { force: true });
  rmdirSync(directory);
}
