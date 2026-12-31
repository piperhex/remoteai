// Build a disposable launcher APK. The application under test performs both package operations.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sdk = process.env.ANDROID_HOME;
const serial = process.env.REMOTEAI_ANDROID_EMULATOR;
if (!sdk || !/^emulator-\d+$/.test(serial ?? '')) {
  throw new Error('Set ANDROID_HOME and select a test emulator with REMOTEAI_ANDROID_EMULATOR');
}
const adb = (...args) => execFileSync(join(sdk, 'platform-tools', 'adb'), ['-s', serial, ...args],
  { encoding: 'utf8', timeout: 30_000, windowsHide: true }).trim();
const app = 'ai.remote.display.test.notes';
const installed = () => adb('shell', 'pm', 'list', 'packages', '--user', '0', app)
  .split(/\r?\n/).includes('package:' + app);
if (adb('shell', 'getprop', 'ro.kernel.qemu') !== '1' || adb('shell', 'getprop', 'sys.boot_completed') !== '1'
  || adb('shell', 'am', 'get-current-user') !== '0') throw new Error('Boot an isolated emulator as user 0 first');
if (adb('shell', 'pm', 'list', 'packages', '-u', app)) throw new Error('Test package already exists');
const tools = join(sdk, 'build-tools', '36.0.0');
const jdk = name => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', name) : name;
const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'remoteai-apk-'));
const apk = join(dir, 'Daily Notes.apk');
const options = { stdio: 'inherit', windowsHide: true };
const run = (file, ...args) => execFileSync(file, args, { ...options, cwd: dir });

function build() {
  const password = randomBytes(16).toString('hex');
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'fixture.bin'), randomBytes(410_000));
  writeFileSync(join(dir, 'AndroidManifest.xml'), '<manifest xmlns:android="http://schemas.android.com/apk/res/android"'
    + ' package="' + app + '" android:versionCode="1" android:versionName="1.0">'
    + '<uses-sdk android:minSdkVersion="29" android:targetSdkVersion="35" />'
    + '<application android:label="Daily Notes" android:icon="@android:drawable/ic_menu_edit" android:hasCode="false">'
    + '<activity android:name="android.app.Activity" android:exported="true"><intent-filter>'
    + '<action android:name="android.intent.action.MAIN" />'
    + '<category android:name="android.intent.category.LAUNCHER" />'
    + '</intent-filter></activity></application></manifest>');
  run(join(tools, 'aapt'), 'package', '-M', 'AndroidManifest.xml', '-A', 'assets',
    '-I', join(sdk, 'platforms', 'android-36', 'android.jar'), '-F', 'unsigned.apk');
  run(join(tools, 'zipalign'), '4', 'unsigned.apk', apk);
  run(jdk('keytool'), '-genkeypair', '-keystore', 'test.p12', '-storepass', password, '-alias', 'test',
    '-keyalg', 'RSA', '-dname', 'CN=Display Test', '-validity', '1');
  run(jdk('java'), '-jar', join(tools, 'lib', 'apksigner.jar'), 'sign', '--ks', 'test.p12', '--ks-pass',
    'pass:' + password, apk);
}

function exercise() {
  const env = { ...process.env, REMOTEAI_ANDROID_SERIAL: serial, REMOTEAI_ANDROID_APK_FIXTURE: apk,
    REMOTEAI_ANDROID_FIRST: app, REMOTEAI_ANDROID_SECOND: app };
  const cwd = join(root, 'apps', 'desktop');
  if (process.argv[2] === '--webview2') {
    if (process.platform !== 'win32' || !process.argv[3]) throw Error('Pass the Windows Tauri test executable.');
    execFileSync(process.execPath, ['scripts/test-android-display-native.mjs', resolve(process.argv[3])],
      { ...options, cwd, env });
    return;
  }
  execFileSync('cargo', ['build', '--locked', '--manifest-path', 'crates/android-display/Cargo.toml',
    '--example', 'test-host'], { ...options, cwd: root });
  execFileSync(process.execPath, ['../../scripts/test-playwright.mjs', '--config',
    'scripts/playwright.android-display.config.ts', 'android-display-packages.pw.ts', '-g', 'emulator APK',
    '--output', join(root, '.artifacts/android-packages/results'), '--max-failures=1'], { ...options, cwd, env });
}

try {
  build();
  exercise();
  if (installed()) throw new Error('Test package is still installed');
} finally {
  try {
    if (installed()) adb('shell', 'pm', 'uninstall', '--user', '0', app);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
