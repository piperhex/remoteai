// Opt-in isolated loopback relay run. No host TURN, Redis, database, credentials, or captures.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { textPatterns } from './text-patterns.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const admin = fileURLToPath(new URL('../../../admin/', import.meta.url));
const local = mkdtempSync(join(tmpdir(), 'rtc-check-'));
const secret = randomBytes(32).toString('hex');
const prefix = 'rtc-loop-' + secret.slice(0, 10);
const containers = [];
const options = { encoding: 'utf8', windowsHide: true };
const webview = process.argv[2];
const docker = (...args) => execFileSync('docker', args, options).trim();
const namespace = ['--network', 'container:' + prefix];
const publish = ['33479/tcp', '33479/udp', '33480/tcp', '33481/tcp', '33481/udp', '33482/tcp']
  .flatMap(port => ['-p', '127.0.0.1:' + port.split('/')[0] + ':' + port]);

function launch(suffix, ...args) {
  const name = prefix + suffix;
  const id = docker('run', '--detach', '--name', name, ...args);
  containers.push(id);
}

function compile() {
  const overlay = join(local, 'overlay.json');
  const target = join(admin, 'internal/chattraffic/desktop_transport_test.go');
  writeFileSync(overlay, JSON.stringify({ Replace: { [target]: join(here, 'relay_fixture.go') } }));
  execFileSync('go', ['test', '-c', '-overlay', overlay, '-o', join(local, 'fixture'), './internal/chattraffic'],
    { ...options, cwd: admin, env: { ...process.env, GOOS: 'linux', GOARCH: 'amd64', CGO_ENABLED: '0' } });
  const output = execFileSync('cargo', ['test', '--locked', '--no-run', '--message-format=json'],
    { ...options, cwd: here, maxBuffer: 10_000_000 });
  return output.trim().split('\n').map(line => JSON.parse(line)).find(v => v.executable && v.profile.test).executable;
}

async function setup() {
  launch('', ...publish, '-e', 'POSTGRES_USER=parity', '-e', 'POSTGRES_PASSWORD=local-parity-only',
    '-e', 'POSTGRES_DB=admin_go', 'postgres:16-alpine');
  launch('-redis', ...namespace, 'redis:7.4.7-alpine', 'redis-server', '--bind', '127.0.0.1');
  const env = ['-e', 'DESKTOP_TURN_SECRET=' + secret, '-e', 'DESKTOP_TURN_REALM=rtc.test'];
  launch('-turn', ...namespace, ...env, '-e', 'DESKTOP_TURN_PUBLIC_IP=192.0.2.1',
    '-v', join(admin, 'scripts/turn-entrypoint.sh') + ':/entrypoint.sh:ro', '--entrypoint', '/bin/sh',
    'coturn/coturn:4.18.0-r0', '/entrypoint.sh', '--relay-threads=1');
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    try { docker('exec', prefix, 'pg_isready', '-h', '127.0.0.1', '-U', 'parity', '-d', 'admin_go'); break; }
    catch { /* A new data directory performs initial schema setup on the first start. */ }
  }
  const migrations = join(admin, 'internal/migrations');
  docker('cp', join(migrations, '001_legacy_schema.sql'), prefix + ':/tmp/initial.sql');
  docker('exec', prefix, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'parity', '-d', 'admin_go', '-f', '/tmp/initial.sql');
  launch('-meter', ...namespace, ...env, '-e', 'RTC_ISOLATED_TEST=1', '-e', 'ADMIN_GO_TRAFFIC_DB_TEST=1',
    '-e', 'ADMIN_GO_TRAFFIC_POSTGRES_PORT=5432', '-e', 'ADMIN_GO_TRAFFIC_REDIS_PORT=6379',
    '-v', local + ':/fixture', '-v', migrations + ':/internal/migrations:ro', '-w', '/internal/chattraffic',
    'golang:1.26.8-alpine', '/fixture/fixture', '-test.run', '^TestDesktopTransportFixture$', '-test.v');
  const ready = join(local, 'ready.json');
  for (let i = 0; i < 60 && !existsSync(ready); i++) await sleep(250);
  if (!existsSync(ready)) throw Error(docker('logs', prefix + '-meter'));
  return JSON.parse(readFileSync(ready, 'utf8'));
}

function run(executable, fixture, mode) {
  const legacy = mode === 'unpaced';
  const port = legacy ? 33481 : 33479;
  const routes = ['direct', `turn:127.0.0.1:${port}?transport=udp`, `turn:127.0.0.1:${port}?transport=tcp`,
    `turns:127.0.0.1:${port + 1}?transport=tcp`];
  for (const url of routes) {
    const env = { ...process.env, CSW_NATIVE_TEST_CA_BASE64: fixture.ca,
      CSW_NATIVE_TEST_ICE: JSON.stringify(url === 'direct' ? [] : [{ ...fixture.ice, urls: [url] }]) };
    delete env.RTC_ADAPTIVE;
    delete env.RTC_DELAY_TEST;
    delete env.RTC_TEXT_SIZES;
    if (legacy) env.UNPACED_TEST = '1';
    else delete env.UNPACED_TEST;
    console.log(mode, url);
    if (webview) {
      env.RTC_FIXTURE_ICE = env.CSW_NATIVE_TEST_ICE;
      env.NATIVE_RTC_TEST_LOOPBACK = '1';
      env.RTC_FIXTURE_ROUTE = url === 'direct' ? url : url.startsWith('turns:') ? 'tls' : url.split('=').at(-1);
      const size = process.argv[3] ?? '1920x1080', fps = process.argv[4] ?? '60';
      execFileSync(process.execPath, [join(here, '../test-native-rtc.mjs'), webview, size, fps],
        { ...options, env, timeout: 120_000, stdio: 'inherit' });
    } else {
      execFileSync(executable, ['desktop_video_transport', '--ignored', '--nocapture'],
        { ...options, env, timeout: 80_000, stdio: 'inherit' });
    }
  }
}

try {
  const executable = compile();
  const fixture = await setup();
  if (webview === '--adaptive') {
    const stress = process.argv.includes('--stress');
    if (stress && process.argv.includes('--text')) throw Error('Use --text or --stress in separate runs');
    const sizes = process.argv.includes('--text') ? textPatterns(local) : undefined;
    const scenarios = sizes ? ['scroll'] : stress ? ['steady'] : ['steady', 'scroll'];
    const paths = stress ? ['loss', 'limited'] : ['direct', 'turn', 'delayed'];
    for (const scenario of scenarios) {
      for (const path of paths) {
        const servers = path === 'direct' ? [] : [{ ...fixture.ice, urls: ['turn:127.0.0.1:33479?transport=udp'] }];
        const env = { ...process.env, CSW_NATIVE_TEST_ICE: JSON.stringify(servers),
          RTC_ADAPTIVE: scenario, RTC_DELAY_TEST: path };
        delete env.UNPACED_TEST;
        if (sizes) env.RTC_TEXT_SIZES = sizes;
        else delete env.RTC_TEXT_SIZES;
        console.log(scenario, path);
        execFileSync(executable, ['desktop_video_transport', '--ignored', '--nocapture'],
          { ...options, env, timeout: 80_000, stdio: 'inherit' });
      }
    }
  } else if (webview === '--web') {
    const ice = [{ ...fixture.ice, urls: ['turn:127.0.0.1:33479?transport=udp'] }];
    const env = { ...process.env, DESKTOP_RELAY_TEST_ICE: JSON.stringify(ice), DESKTOP_RELAY_TEST_PROTOCOL: 'udp' };
    execFileSync(process.execPath, ['scripts/run.mjs', 'playwright', '--config',
      'scripts/playwright.remote-desktop.config.ts', 'remote-desktop-stats.pw.ts'],
      { ...options, cwd: join(here, '../../../web'), env, timeout: 380_000, stdio: 'inherit' });
  } else if (webview === '--phone') {
    const ice = [{ ...fixture.ice, urls: ['turn:127.0.0.1:33479?transport=tcp'] }];
    const env = { ...process.env, RTC_FIXTURE_ICE: JSON.stringify(ice) };
    try {
      execFileSync(process.execPath, [join(here, 'phone.mjs'), ...process.argv.slice(3)],
        { ...options, env, timeout: 240_000, stdio: 'inherit' });
    } catch { process.exitCode = 1; }
  } else {
    for (const mode of webview ? ['paced'] : ['unpaced', 'paced']) run(executable, fixture, mode);
  }
  writeFileSync(join(local, 'finished'), '');
  const status = docker('wait', prefix + '-meter');
  console.log(docker('logs', prefix + '-meter'));
  if (status !== '0') throw Error('Accounting mismatch');
} finally {
  for (const id of containers.reverse()) docker('rm', '-f', '-v', id);
  for (const file of ['ready.json', 'finished', 'fixture', 'overlay.json', 'scroll.txt', 'sizes.json']) {
    rmSync(join(local, file), { force: true });
  }
  rmdirSync(local);
}
