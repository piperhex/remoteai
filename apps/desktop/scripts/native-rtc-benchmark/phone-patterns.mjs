// Generate bounded, local test sources. Only change the rate between streams, at an IDR.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const multiSlice = process.argv.includes('--multi-slice');
const directory = resolve('.artifacts/desktop-perf', multiSlice ? 'phone-sliced' : 'phone-patterns');
mkdirSync(directory, { recursive: true });
function generate(width, fps, rates) {
  for (const rate of rates) {
    const size = width === 2560 ? '2560x1440' : '1920x1080';
    const params = ['aud=1', 'keyint=' + fps, 'min-keyint=' + fps, 'repeat-headers=1', 'scenecut=0'];
    if (!multiSlice && width === 1920) params.push('sliced-threads=0');
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=' + size + ':rate=' + fps,
      '-t', '2', '-an', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
      '-b:v', rate + 'k', '-maxrate', rate + 'k', '-bufsize', rate / 2 + 'k', '-profile:v', 'baseline',
      '-x264-params', params.join(':'), '-f', 'h264', resolve(directory, width + '-' + fps + '-' + rate + '.h264'),
    ], { windowsHide: true });
  }
}
for (const fps of [120, 60]) {
  generate(1920, fps, [200, 350, 500, 700, 900, 1200, 1500, 1800, 2200, 2700, 3400, 4500, 6000, 8000]);
  if (!multiSlice) generate(2560, fps, [350, 700, 1200, 1800, 2700, 3400, 4500, 6000, 8000, 12000]);
}
