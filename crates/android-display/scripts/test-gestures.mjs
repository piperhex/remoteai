// Exercise Android pointer and keyboard input without interacting with apps on a user's phone.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sdk = process.env.ANDROID_HOME;
const serial = process.env.REMOTEAI_ANDROID_EMULATOR;
const screenOff = process.argv[2] === '--screen-off';
const ime = process.argv[2] === '--ime';
if (!sdk || !/^emulator-\d+$/.test(serial ?? '')) throw Error('Select a test emulator and set ANDROID_HOME');
const app = ime ? 'ai.remote.display.test.editors' : 'ai.remote.display.test.gestures';
const adb = (...args) => execFileSync(join(sdk, 'platform-tools', 'adb'), ['-s', serial, ...args],
  { encoding: 'utf8', timeout: 60000, windowsHide: true }).trim();
if (adb('shell', 'getprop', 'ro.kernel.qemu') !== '1' || adb('shell', 'getprop', 'sys.boot_completed') !== '1'
  || adb('shell', 'am', 'get-current-user') !== '0') throw Error('Boot an isolated emulator as user 0 first');
if (adb('shell', 'pm', 'list', 'packages', '-u', app)) throw Error('Test package already exists');

function checkScreenOff() {
  const power = adb('shell', 'dumpsys', 'power');
  const displays = adb('shell', 'cmd', 'display', 'get-displays');
  if (!(Number(adb('shell', 'getprop', 'ro.build.version.sdk')) >= 33)
    || !/\bmStayOn=false\b/.test(power) || !/\bmScreenOffTimeoutSetting=15000\b/.test(power)
    || !/^Display id 0:.*\bstate OFF\b/m.test(displays)) {
    throw Error('Use an Android 13+ emulator with Stay awake off, a 15 s timeout and the main screen off');
  }
}

if (screenOff) checkScreenOff();
const root = fileURLToPath(new URL('../../../', import.meta.url));
const tools = join(sdk, 'build-tools', '36.0.0');
const android = join(sdk, 'platforms', 'android-36', 'android.jar');
const jdk = tool => process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', tool) : tool;
const dir = mkdtempSync(join(tmpdir(), 'remoteai-gestures-'));
const options = { stdio: 'inherit', windowsHide: true };
const run = (file, ...args) => execFileSync(file, args, { ...options, cwd: dir });

function build() {
  const password = randomBytes(16).toString('hex');
  const activity = ime ? 'Editors' : 'Gestures';
  const label = ime ? 'Reply editor' : 'ScaleGestureDetector';
  const source = join(root, 'crates/android-display/tests/gestures', activity + '.java');
  writeFileSync(join(dir, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${app}" android:versionCode="1" android:versionName="1">
    <uses-sdk android:minSdkVersion="29" android:targetSdkVersion="35" />
    <application android:label="${label}" android:icon="@android:drawable/ic_menu_zoom"
        android:theme="@android:style/Theme.Material.Light.NoActionBar.Fullscreen">
      <activity android:name="ai.remote.display.test.${activity}" android:exported="true">
        <intent-filter>
          <action android:name="android.intent.action.MAIN" />
          <category android:name="android.intent.category.LAUNCHER" />
        </intent-filter>
      </activity>
    </application>
  </manifest>`);
  run(jdk('javac'), '-g:none', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath', android,
    '-d', dir, source);
  const classes = readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.class'));
  run(jdk('java'), '-cp', join(tools, 'lib/d8.jar'), 'com.android.tools.r8.D8', '--release', '--min-api', '29',
    '--lib', android, '--output', dir, ...classes);
  run(join(tools, 'aapt'), 'package', '-M', 'AndroidManifest.xml', '-I', android, '-F', 'raw.apk');
  run(join(tools, 'aapt'), 'add', 'raw.apk', 'classes.dex');
  run(join(tools, 'zipalign'), '4', 'raw.apk', 'gestures.apk');
  run(jdk('keytool'), '-genkeypair', '-keystore', 'test.p12', '-storepass', password, '-alias', 'test',
    '-keyalg', 'RSA', '-dname', 'CN=Display Test', '-validity', '1');
  run(jdk('java'), '-jar', join(tools, 'lib/apksigner.jar'), 'sign', '--ks', 'test.p12', '--ks-pass',
    'pass:' + password, 'gestures.apk');
}

function exercise() {
  const env = { ...process.env, REMOTEAI_ANDROID_SERIAL: serial, REMOTEAI_ANDROID_FIRST: app,
    REMOTEAI_ANDROID_SECOND: process.argv[2] === '--keymap' ? 'com.android.settings' : app,
    REMOTEAI_ANDROID_SCREEN_OFF: screenOff ? '1' : '0' };
  const cwd = join(root, 'apps/desktop');
  if (process.argv[2] === '--tauri') {
    execFileSync('cargo', ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--test',
      'codex_switch_lib_tests', 'remote_input_survives_an_empty_local_layout', '--', '--ignored'],
    { ...options, env, cwd });
    return;
  }
  execFileSync('cargo', ['build', '--locked', '--manifest-path', 'crates/android-display/Cargo.toml',
    '--example', 'test-host'], { ...options, cwd: root });
  const tests = process.argv[2] === '--keymap' ? ['android-display-keymap.pw.ts', ...process.argv.slice(3)]
    : ['android-display-input.pw.ts', '--grep', ime ? 'virtual reply' : 'wheel pinch gestures',
      ...process.argv.slice(3)];
  execFileSync(process.execPath, ['../../scripts/test-playwright.mjs', '--config',
    'scripts/playwright.android-display.config.ts', ...tests],
  { ...options, env, cwd });
  if (screenOff) checkScreenOff();
}

try {
  build();
  if (!adb('install', join(dir, 'gestures.apk')).includes('Success')) throw Error('Install failed');
  try { exercise(); } finally { console.log(adb('uninstall', app)); }
} finally { rmSync(dir, { recursive: true, force: true }); }
