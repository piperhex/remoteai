import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sdk = process.env.ANDROID_HOME;
const jdk = tool => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', tool) : tool;
if (!sdk) throw new Error('Set ANDROID_HOME to the Android SDK directory');
const android = join(sdk, 'platforms', 'android-36', 'android.jar');
const dexer = join(sdk, 'build-tools', '36.0.0', 'lib', 'd8.jar');
const server = join(root, 'assets', 'scrcpy-server-v5.2');
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
if (digest(server) !== '24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56') {
  throw new Error('Expected the official scrcpy-server-v5.2 asset');
}

const output = join(root, 'assets', 'remoteai.dex');
const build = mkdtempSync(join(tmpdir(), 'remoteai-agent-'));
const classes = join(build, 'classes');
try {
  mkdirSync(classes);
  const sources = readdirSync(join(root, 'agent')).filter(name => name.endsWith('.java'));
  execFileSync(jdk('javac'), ['-g:none', '-encoding', 'UTF-8', '-source', '8', '-target', '8',
    '-bootclasspath', android, '-d', classes, ...sources.map(file => join(root, 'agent', file))], { stdio: 'inherit' });
  const files = readdirSync(classes, { recursive: true }).filter(file => file.endsWith('.class'));
  execFileSync(jdk('java'), ['-cp', dexer, 'com.android.tools.r8.D8', '--release', '--min-api', '29',
    '--lib', android, '--output', build, ...files.map(file => join(classes, file))], { stdio: 'inherit' });
  const result = join(build, 'classes.dex');
  if (!process.argv.includes('--check')) copyFileSync(result, output);
  if (digest(result) !== digest(output)) throw new Error('Rebuild the Android helper');
  if (process.argv.includes('--check')) {
    // Compile tests only after packaging. InputType constants are inlined for the host JVM.
    execFileSync(jdk('javac'), ['-encoding', 'UTF-8', '-cp', [classes, android].join(delimiter),
      '-d', classes, join(root, 'scripts', 'FieldEditTest.java')], { stdio: 'inherit' });
    execFileSync(jdk('java'), ['-ea', '-cp', classes, 'ai.remote.display.FieldEditTest'], { stdio: 'inherit' });
  }
  console.log(digest(output));
} finally {
  rmSync(build, { recursive: true, force: true });
}
