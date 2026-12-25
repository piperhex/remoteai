// Explicit opt-in only. Two newly signed packages provide distinct, otherwise silent test displays.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serial = process.env.REMOTEAI_ANDROID_EMULATOR;
if (!/^emulator-\d+$/.test(serial ?? '')) throw new Error('Set REMOTEAI_ANDROID_EMULATOR to a test emulator');
const root = fileURLToPath(new URL('..', import.meta.url));
const sdk = process.env.ANDROID_HOME;
if (!sdk) throw new Error('Set ANDROID_HOME to the Android SDK directory');
const jdk = tool => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', tool) : tool;
const tools = join(sdk, 'build-tools', '36.0.0');
const android = join(sdk, 'platforms', 'android-36', 'android.jar');
const adb = (...args) => execFileSync(join(sdk, 'platform-tools', 'adb'), ['-s', serial, ...args],
  { encoding: 'utf8', timeout: 30000, windowsHide: true }).trim();
if (adb('shell', 'getprop', 'ro.kernel.qemu') !== '1' || adb('shell', 'getprop', 'sys.boot_completed') !== '1') {
  throw new Error('Boot the test emulator first');
}
const packages = ['ai.remote.display.test.low', 'ai.remote.display.test.high'];
if (adb('shell', 'pm', 'list', 'packages', 'ai.remote.display.test')) throw new Error('Test package already installed');
const dir = mkdtempSync(join(tmpdir(), 'remoteai-audio-'));
const installed = [];
const password = randomBytes(16).toString('hex');
const run = (file, ...args) => execFileSync(file, args, { cwd: dir, stdio: 'inherit', windowsHide: true });
const aapt = (...args) => run(join(tools, 'aapt'), ...args);
function install(name) {
  writeFileSync(join(dir, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${name}" android:versionCode="1" android:versionName="1">
    <uses-sdk android:minSdkVersion="33" android:targetSdkVersion="35" />
    <application android:allowAudioPlaybackCapture="true" android:label="${name}">
      <activity android:name="ai.remote.display.test.Tone" android:exported="true">
        <intent-filter>
          <action android:name="android.intent.action.MAIN" />
          <category android:name="android.intent.category.LAUNCHER" />
        </intent-filter>
      </activity>
    </application>
  </manifest>`);
  aapt('package', '-M', 'AndroidManifest.xml', '-I', android, '-F', name + '.apk');
  aapt('add', name + '.apk', 'classes.dex');
  run(join(tools, 'zipalign'), '4', name + '.apk', name + '.aligned.apk');
  run(jdk('java'), '-jar', join(tools, 'lib', 'apksigner.jar'), 'sign', '--ks', 'test.p12', '--ks-pass',
    'pass:' + password, name + '.aligned.apk');
  if (!adb('install', join(dir, name + '.aligned.apk')).includes('Success')) throw new Error('Install failed');
  installed.push(name);
}
try {
  run(jdk('keytool'), '-genkeypair', '-keystore', 'test.p12', '-storepass', password, '-alias', 'test',
    '-keyalg', 'RSA', '-dname', 'CN=Display Test', '-validity', '1');
  run(jdk('javac'), '-g:none', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath', android,
    '-d', dir, join(root, 'tests', 'audio', 'Tone.java'));
  run(jdk('java'), '-cp', join(tools, 'lib', 'd8.jar'), 'com.android.tools.r8.D8', '--release', '--min-api', '33',
    '--lib', android, '--output', dir, join(dir, 'ai', 'remote', 'display', 'test', 'Tone.class'));
  for (const name of packages) install(name);
  run('cargo', 'test', '--locked', '--manifest-path', join(root, 'Cargo.toml'), '--test', 'audio', '--',
    '--ignored', '--nocapture');
} finally {
  for (const name of installed) console.log(name, adb('uninstall', name));
  rmSync(dir, { recursive: true, force: true });
}
