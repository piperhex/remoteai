// Optional Windows NVENC check. This does not use a capture device, network or running desktop session.
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { textQuality, writeScrollText } from './text-patterns.mjs';

const samples = process.argv[2] ? resolve(process.argv[2]) : undefined;
if (samples) mkdirSync(samples, { recursive: true });
const directory = mkdtempSync(join(tmpdir(), 'rtc-text-quality-'));
try {
  writeScrollText(directory);
  for (const [kbps, fps] of [[1800, 60], [1800, 30], [2520, 30], [3528, 30],
    [4939, 30], [6915, 34], [9681, 48], [12000, 60]]) {
    console.log(JSON.stringify(textQuality(directory, kbps, fps, samples)));
  }
} finally {
  rmSync(join(directory, 'scroll.txt'), { force: true });
  rmdirSync(directory);
}
