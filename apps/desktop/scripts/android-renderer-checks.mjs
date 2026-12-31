// Optional WebView2 stress checks. Instrument the isolated test browser context only.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';

const run = promisify(execFile);
const MAX_ROUNDS = 100;
const SAMPLE_EVERY = 4;

function countVideo() {
  if (location.hostname !== '127.0.0.1' || window.androidVideoCounts) return;
  const counts = { created: 0, closed: 0, frames: 0, released: 0, queue: 0 };
  window.androidVideoCounts = counts;
  const received = new WeakSet();
  const close = VideoFrame.prototype.close;
  VideoFrame.prototype.close = function () {
    if (received.delete(this)) counts.released++;
    return close.call(this);
  };
  window.VideoDecoder = class extends VideoDecoder {
    constructor(init) {
      super({ ...init, output(frame) {
        counts.frames++;
        received.add(frame);
        init.output(frame);
      } });
      counts.created++;
    }
    decode(chunk) {
      super.decode(chunk);
      counts.queue = Math.max(counts.queue, this.decodeQueueSize);
    }
    close() {
      super.close();
      counts.closed++;
    }
  };
}

async function checkVideo(page, active = 1) {
  const counts = await page.evaluate(() => window.androidVideoCounts);
  expect(counts.frames).toBeGreaterThan(0);
  expect(counts.frames).toBe(counts.released);
  expect(counts.created - counts.closed).toBe(active);
  expect(counts.queue).toBeLessThanOrEqual(6);
  return counts;
}

async function processCounts(pid) {
  const script = [
    '$target = [int]$env:REMOTEAI_TEST_PROCESS',
    '$tcp = Get-NetTCPConnection -OwningProcess $target -State Established -ErrorAction SilentlyContinue',
    '@{ sockets = @($tcp).Count; handles = (Get-Process -Id $target).HandleCount } | ConvertTo-Json -Compress',
  ];
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script.join('; ')], {
    windowsHide: true, timeout: 15_000, env: { ...process.env, REMOTEAI_TEST_PROCESS: String(pid) },
  });
  return JSON.parse(stdout);
}

export async function rendererChecks(page, pid) {
  const value = process.env.REMOTEAI_ANDROID_WINDOW_ROUNDS;
  if (!value) return;
  const rounds = Number(value);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_ROUNDS) {
    throw Error('REMOTEAI_ANDROID_WINDOW_ROUNDS must be an integer between 1 and ' + MAX_ROUNDS);
  }
  await page.context().addInitScript(countVideo);
  let baseline;
  const sample = async step => {
    const counts = await checkVideo(page);
    if (step % SAMPLE_EVERY && step !== rounds) return;
    const { sockets, handles } = await processCounts(pid);
    console.log('Native resources', { step, ...counts, sockets, handles });
    expect(sockets).toBeGreaterThan(0);
    baseline ??= sockets;
    // A device scan or audio capture may temporarily add a connection per app.
    expect(sockets).toBeLessThanOrEqual(baseline + 2);
  };
  const idle = async () => {
    const counts = await checkVideo(page, 0);
    console.log('All main video resources released on leaving the page', counts);
  };
  return { rounds, checkVideo, sample, idle };
}
