import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function runRecorded({ command, args, log, env = process.env }) {
  mkdirSync(dirname(log), { recursive: true });
  return new Promise((resolve, reject) => {
    const output = createWriteStream(log, { flags: 'wx' });
    const child = spawn(command, args, { env, stdio: ['inherit', 'pipe', 'pipe'] });
    output.on('error', error => { child.kill(); reject(error); });
    child.stdout.on('data', chunk => { process.stdout.write(chunk); output.write(chunk); });
    child.stderr.on('data', chunk => { process.stderr.write(chunk); output.write(chunk); });
    child.on('error', error => { output.end(); reject(error); });
    child.on('close', (code, signal) => output.end(() => resolve({ code: code ?? 1, signal })));
  });
}
