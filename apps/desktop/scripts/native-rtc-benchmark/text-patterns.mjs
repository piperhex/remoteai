// Opt-in Windows fixture. Only the lengths of synthetic H.264 access units enter the RTC benchmark.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ffmpeg = fileURLToPath(new URL('../../src-tauri/resources/remote-desktop/runtime/ffmpeg.exe', import.meta.url));
const profiles = [[1800, 30], [1980, 30], [2520, 30], [2772, 30], [3528, 30], [3881, 30],
  [4939, 30], [5433, 30], [6915, 34], [7606, 38], [9681, 48], [10649, 53], [12000, 60],
  [1800, 60], [1980, 60], [2520, 60]];

function videoInput(fps) {
  const columns = [20, 860, 1700].map(x =>
    "drawtext=fontfile='C\\:/Windows/Fonts/msyh.ttc':textfile=scroll.txt:fontsize=17:" +
    `line_spacing=9:fontcolor=0x1a2031:x=${x}:y=10`);
  return {
    input: ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0xf8f8f8:s=2560x2304:r=${fps}`],
    filters: [...columns, `crop=2560:1440:0:n*420/${fps}`].join(','),
  };
}

function encode(directory, kbps, fps, format) {
  const { input, filters } = videoInput(fps);
  return execFileSync(ffmpeg, [
    ...input, '-vf', filters, '-t', '2', '-an', '-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'ull', '-rc', 'vbr',
    '-b:v', kbps + 'k', '-maxrate', kbps + 'k', '-bufsize', String(kbps * 500), '-bf', '0', '-g', String(2 * fps),
    '-zerolatency', '1', '-profile:v', 'baseline', '-delay', '0', '-rc-lookahead', '0', '-forced-idr', '1',
    '-f', format, '-',
  ], { cwd: directory, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
}

function frameLengths(directory, kbps, fps) {
  const output = encode(directory, kbps, fps, 'framecrc').toString('utf8');
  const lengths = output.split('\n').filter(line => line.startsWith('0,')).map(line => Number(line.split(',')[4]));
  if (lengths.length !== 2 * fps || lengths.some(n => !Number.isSafeInteger(n) || n < 22)) {
    throw Error('Unexpected access unit sizes');
  }
  return { bitrate: kbps * 1000, fps, lengths };
}

export function writeScrollText(directory) {
  const rows = Array.from({ length: 90 }, (_, i) =>
    `${String(i).padStart(3, '0')}   远程桌面测试    文件目录与文字预览    ${i * 341} / ${i * 37}    中文、标点符号和数字    1920 × 1080`);
  writeFileSync(join(directory, 'scroll.txt'), rows.join('\n'));
}

export function textPatterns(directory) {
  writeScrollText(directory);
  const patterns = profiles.map(([kbps, fps]) => frameLengths(directory, kbps, fps));
  const file = join(directory, 'sizes.json');
  writeFileSync(file, JSON.stringify(patterns));
  return file;
}

/** Compare decoded luma with the same source frame, outside the transport benchmark. */
export function textQuality(directory, kbps, fps, samples) {
  const { input, filters } = videoInput(fps);
  const bytes = encode(directory, kbps, fps, 'h264');
  const sync = `settb=1/${fps},setpts=N`;
  const output = execFileSync(ffmpeg, [
    ...input, '-f', 'h264', '-i', 'pipe:0', '-filter_complex',
    `[0:v]${filters},${sync}[ref];[1:v]${sync}[decoded];[decoded][ref]ssim=stats_file=-:shortest=1`,
    '-frames:v', String(2 * fps), '-f', 'null', '-',
  ], { input: bytes, cwd: directory, windowsHide: true, encoding: 'utf8' });
  const scores = [...output.matchAll(/\bY:([\d.]+)/g)].map(match => Number(match[1]));
  if (scores.length !== 2 * fps || scores.some(value => !Number.isFinite(value))) {
    throw Error('Unexpected number of matched reference frames');
  }
  if (samples) {
    // Take the same rectangle at the one-second mark from the bitstream measured above.
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-n', '-f', 'h264', '-i', 'pipe:0',
      '-vf', `select=eq(n\\,${fps}),crop=800:168:0:100`, '-fps_mode', 'passthrough', '-update', '1',
      join(samples, `scroll-${kbps}k-${fps}fps.png`)], { input: bytes, cwd: directory, windowsHide: true });
  }
  const mean = values => values.reduce((sum, n) => sum + n, 0) / values.length;
  // The 30 fps reference visits the same scroll positions as even frames at 60 fps.
  const matched = fps % 30 === 0 ? mean(scores.filter((_, i) => i % (fps / 30) === 0)) : undefined;
  return { kbps, fps, frames: scores.length, actualKbps: bytes.length * 8 / 2000, lumaSsim: mean(scores),
    matched30: matched, firstFrame: scores[0] };
}
