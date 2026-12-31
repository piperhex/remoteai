import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'apps/desktop/src-tauri/desktop-video-macos');
const cache = join(root, '.codex-tmp/remote-desktop-macos');
const destination = join(root, 'apps/desktop/src-tauri/resources/remote-desktop/runtime');
const service = join(root, 'apps/desktop/src-tauri/target/desktop-video/Remote AI Capture.app');
const hostId = 'dev.codex.switch.desktop-video-host';

export function buildDesktopVideoMacos() {
  if (process.platform !== 'darwin') return;
  mkdirSync(cache, { recursive: true });
  mkdirSync(destination, { recursive: true });
  const sources = readdirSync(source).filter(name => name.endsWith('.swift')).sort().map(name => join(source, name));
  const binaries = ['arm64', 'x86_64'].map(arch => {
    const output = join(cache, `desktop-video-${arch}`);
    run('xcrun', ['swiftc', '-parse-as-library', '-swift-version', '5', '-O',
      '-target', `${arch}-apple-macos13.0`, ...sources, '-o', output]);
    return output;
  });
  const host = join(destination, 'desktop-video-macos');
  const contents = join(service, 'Contents');
  const recorder = join(contents, 'MacOS', 'desktop-video-macos');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(join(contents, 'Resources'), { recursive: true });
  // A new host build, architecture or signing timestamp must not reinstall an unchanged recorder.
  const revision = createHash('sha256');
  for (const input of [...sources, join(source, 'Info.plist'), fileURLToPath(import.meta.url)]) {
    revision.update(readFileSync(input)).update('\0');
  }
  writeFileSync(join(contents, 'Resources', 'source.sha256'), revision.digest('hex'));
  copyFileSync(join(source, 'Info.plist'), join(contents, 'Info.plist'));
  run('xcrun', ['lipo', '-create', ...binaries, '-output', host]);
  copyFileSync(host, recorder);
  const identity = process.env.APPLE_SIGNING_IDENTITY || '-';
  const sign = ['--force', '--options', 'runtime', '--sign', identity];
  run('/usr/bin/codesign', [...sign, '--identifier', hostId, host]);
  run('/usr/bin/codesign', [...sign, service]);
  for (const executable of [host, recorder]) {
    run('xcrun', ['lipo', executable, '-verify_arch', 'arm64', 'x86_64']);
    run(executable, ['--self-test']);
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`macOS desktop video build failed: ${command}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildDesktopVideoMacos();
