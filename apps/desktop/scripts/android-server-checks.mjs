// Opt in only on a dedicated test device that exposes app_process arguments to adb shell.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';

const run = promisify(execFile);
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const candidate = sdk && join(sdk, 'platform-tools', 'adb.exe');
const executable = candidate && existsSync(candidate) ? candidate : 'adb';
const enabled = process.env.REMOTEAI_ANDROID_CHECK_PROCESSES === '1';

async function adb(serial, ...args) {
  const { stdout } = await run(executable, ['-s', serial, ...args], {
    encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
  });
  return stdout.split(/\r?\n/);
}

async function inspect(serial) {
  const processes = await adb(serial, 'shell', 'ps', '-A', '-o', 'PID,NAME,ARGS');
  const servers = processes.flatMap(line => {
    const match = /^\s*(\d+)\s+app_process\w*\s+.*com\.genymobile\.scrcpy\.Server .*vd_name=RemoteAI-([\da-f]{8})\b/
      .exec(line);
    return match ? [match[1] + '/' + match[2]] : [];
  }).sort();
  const forwards = await adb(serial, 'forward', '--list');
  const tunnels = forwards.filter(line => line.startsWith(serial + ' ') && line.includes('localabstract:scrcpy_'));
  const directory = await adb(serial, 'shell', 'ls', '-1', '/data/local/tmp/');
  const files = directory.filter(file => /^remoteai-[\da-f]{32}\.(jar|dex)$/.test(file)).sort();
  return { servers, tunnels, files };
}

export async function observeServers(serial) {
  if (!enabled) return async () => {};
  const before = await inspect(serial);
  expect(before.servers).toHaveLength(2);
  expect(before.tunnels).toEqual([]);
  expect(before.files).toHaveLength(4);
  return async () => {
    expect(await inspect(serial)).toEqual(before);
    console.log('Same scrcpy PIDs and display names across moves, no ADB forwards:', before.servers);
  };
}

export async function verifyShutdown(serial) {
  if (!enabled) return;
  await expect.poll(() => inspect(serial), { timeout: 12_000 }).toEqual({ servers: [], tunnels: [], files: [] });
  console.log('No test servers, forwards or assets remain on the device.');
}
