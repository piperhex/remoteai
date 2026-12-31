import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const src = resolve('apps/desktop/src-tauri');
const fixtures = resolve('scripts/installer-fixture');
const tools = join(process.env.LOCALAPPDATA ?? '', 'tauri');
const nsis = process.env.REMOTEAI_TEST_NSIS ?? join(tools, 'NSIS', 'makensis.exe');
const wix = process.env.REMOTEAI_TEST_WIX ?? join(tools, 'WixTools314');
// Explicit CI paths are required. Local non-Windows or frontend-only checkouts can skip native tests.
const available = (file, configured) => process.platform === 'win32' && (!!configured || existsSync(file));
const read = path => readFileSync(path, 'utf8');
const config = JSON.parse(read(join(src, 'tauri.conf.json')));
const files = {
  md: 'Markdown', rmind: 'MindMap', xmind: 'Xmind', xlsx: 'Workbook', html: 'HTML', htm: 'HTML', pdf: 'PDF',
};

function scratch() {
  const parent = resolve('.codex-tmp');
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, 'installer-associations-'));
}

function run(program, args, cwd) {
  const result = spawnSync(program, args, { cwd, windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 0, [program, result.error, result.stdout, result.stderr].join('\n'));
  return result.stdout;
}

test('NSIS installs choices without replacing defaults and removes only the owning install', {
  skip: !available(nsis, process.env.REMOTEAI_TEST_NSIS),
}, () => {
  const directory = scratch();
  const output = join(directory, 'associations.exe');
  const registry = 'Software\\RemoteAI-Association-Test-' + randomUUID();
  const values = { directory, output, registry, associations: join(src, 'windows/installer-associations.nsh') };
  const hooks = read(join(src, config.bundle.windows.nsis.installerHooks));
  assert.match(hooks, /NSIS_HOOK_POSTINSTALL[^]*?!insertmacro CswRegisterAssociations/);
  assert.match(hooks, /NSIS_HOOK_POSTUNINSTALL[^]*?!insertmacro CswUnregisterAssociations/);
  const input = join(directory, 'fixture.nsi');
  writeFileSync(input, read(join(fixtures, 'associations.nsi')).replace(/@(\w+)@/g, (_, key) => values[key]));
  run(nsis, ['/V2', input], directory);
  try {
    run(output, ['/S'], directory);
  } finally {
    spawnSync('reg.exe', ['delete', 'HKCU\\' + registry, '/f'], { windowsHide: true, stdio: 'ignore' });
  }
});

test('WiX registers the installed executable and quotes each shell parameter across MSI features', {
  skip: !available(join(wix, 'light.exe'), process.env.REMOTEAI_TEST_WIX),
}, () => {
  const directory = scratch();
  const { fragmentPaths, componentRefs } = config.bundle.windows.wix;
  assert.ok(componentRefs.includes('RemoteAIAssociations'));
  const fragment = fragmentPaths.find(name => name.endsWith('/installer-associations.wxs'));
  writeFileSync(join(directory, 'csw.exe'), 'Installer test placeholder');
  run(join(wix, 'candle.exe'), ['-arch', 'x64', join(fixtures, 'associations.wxs'), join(src, fragment)], directory);
  const msi = join(directory, 'fixture.msi');
  run(join(wix, 'light.exe'), ['-out', msi, 'associations.wixobj', 'installer-associations.wixobj'], directory);
  const rows = JSON.parse(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
    join(fixtures, 'read-associations.ps1'), msi], directory));
  const cap = 'Software\\Clients\\StartMenuInternet\\RemoteAI\\Capabilities';
  const get = (path, name = '') => rows['2\\' + path + '\\' + name];
  const command = id => get('Software\\Classes\\RemoteAI.' + id + '\\shell\\open\\command');
  assert.equal(get('Software\\RegisteredApplications', 'Remote AI'), cap);
  for (const scheme of ['http', 'https']) {
    assert.equal(get(cap + '\\URLAssociations', scheme), 'RemoteAI.URL');
    assert.equal(get('Software\\Classes\\' + scheme), undefined);
  }
  const binary = config.mainBinaryName ?? read(join(src, 'Cargo.toml')).match(/^default-run\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(binary);
  const exe = `"[INSTALLDIR]${binary}.exe"`;
  assert.equal(get('Software\\Clients\\StartMenuInternet\\RemoteAI\\shell\\open\\command'), exe);
  assert.equal(get(cap, 'ApplicationIcon'), exe + ',0');
  assert.equal(command('URL'), exe + ' --open-url "%1"');
  for (const [ext, id] of Object.entries(files)) {
    const path = 'Software\\Classes\\.' + ext;
    assert.equal(get(path), undefined);
    assert.equal(get(path + '\\OpenWithProgids', 'RemoteAI.' + id), '');
    assert.equal(get(cap + '\\FileAssociations', '.' + ext), 'RemoteAI.' + id);
    assert.equal(command(id), exe + ' --open-file "%1"');
  }
});

test('macOS and Linux advertise all viewers, both web schemes and the original app link', () => {
  const mac = JSON.parse(read(join(src, 'tauri.macos.conf.json')));
  const { deb, appimage } = JSON.parse(read(join(src, 'tauri.linux.conf.json'))).bundle.linux;
  const desktop = read(join(src, deb.desktopTemplate));
  assert.match(desktop, /^Exec={{exec}} %U$/m);
  assert.ok(desktop.includes('WebBrowser;'));
  assert.deepEqual(deb.files, appimage.files);
  const types = read(join(src, deb.files['/usr/share/mime/packages/dev.codex.switch.xml']));
  for (const ext of ['rmind', 'xmind']) assert.ok(types.includes('*.' + ext));
  for (const mime of ['text/markdown', 'application/vnd.remoteai.rmind', 'application/vnd.xmind.workbook',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/html', 'application/pdf']) {
    assert.ok(desktop.includes(mime + ';'));
  }
  const schemes = mac.plugins['deep-link'].desktop.flatMap(entry => entry.schemes);
  for (const scheme of ['cswitch', 'http', 'https']) {
    assert.ok(schemes.includes(scheme));
    assert.ok(desktop.includes('x-scheme-handler/' + scheme + ';'));
  }
  assert.deepEqual(mac.bundle.fileAssociations.flatMap(entry => entry.ext).sort(), Object.keys(files).sort());
  const pdf = mac.bundle.fileAssociations.find(entry => entry.ext.includes('pdf'));
  assert.deepEqual(pdf.contentTypes, ['com.adobe.pdf']);
  assert.equal(pdf.mimeType, 'application/pdf');
  assert.equal(pdf.role, 'Viewer');
  assert.equal(pdf.rank, 'Alternate');
});
