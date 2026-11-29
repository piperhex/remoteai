import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const release = read('.github/workflows/release.yml');
const validation = read('.github/workflows/desktop-validation.yml');

function matrices(workflow) {
  const expression = workflow.match(/include: >-\s+\$\{\{ fromJSON\(([\s\S]*?)\) \}\}/)?.[1];
  assert.ok(expression, 'dynamic platform matrix must exist');
  return [...expression.matchAll(/'(\[[\s\S]*?\])'/g)].map(match => JSON.parse(match[1]));
}

test('each release scope validates each native host once and preserves every packaging target', () => {
  const hosts = matrices(validation);
  assert.deepEqual(hosts.map(rows => rows.map(row => row.name)), [
    ['linux-x64'], ['macos-arm64', 'linux-x64'], ['windows-x64', 'macos-arm64', 'linux-x64'],
  ]);
  for (const rows of hosts) assert.equal(new Set(rows.map(row => row.platform)).size, rows.length);
  assert.deepEqual(matrices(release).map(rows => rows.map(row => row.name)), [
    ['ubuntu-x86_64'], ['macos-aarch64', 'macos-x86_64', 'ubuntu-x86_64'],
    ['macos-aarch64', 'macos-x86_64', 'ubuntu-x86_64', 'windows-x86_64', 'windows-aarch64'],
  ]);
  assert.doesNotMatch(release, /cargo nextest|cargo test|lerna run check/);
  assert.match(release, /needs: \[create-release, validate\]/);
  assert.match(release, /uses: \.\/\.github\/workflows\/desktop-validation.yml/);
  assert.match(release, /Verify packaged Windows unattended service/);
  assert.match(validation, /cargo test .*--doc/);
  assert.match(validation, /--stress-count 20/);
});

test('release reuse resolves the tag to a commit and retains an explicit full behavior gate', () => {
  assert.match(validation, /sha=\$\(git rev-parse HEAD\)/);
  assert.match(validation, /VALIDATION_SHA: \$\{\{ steps.source.outputs.sha \}\}/);
  assert.equal((validation.match(/if: needs.source.outputs.reused != 'true'/g) ?? []).length, 1);
  assert.match(validation, /native:\s+needs: source\s+if: inputs.release/);
  assert.match(validation, /Full release behavior tests[\s\S]*?npm test -w @codex-switch\/desktop/);
  assert.match(validation, /node scripts\/i18n.mjs check-host/);
  const frontend = validation.split('  frontend:')[1].split('  native:')[0];
  assert.match(frontend, /git submodule update --init shared packages\/i18n apps\/web/);
});

test('integration runs do not repeat on tags and deployment guards have one owner', () => {
  for (const name of ['web-integration', 'shared-integration', 'admin-deployment']) {
    assert.match(read(`.github/workflows/${name}.yml`), /push:\s+branches: \[master\]/);
  }
  assert.doesNotMatch(read('.github/workflows/web-integration.yml'), /web-deployment.test.mjs/);
  assert.match(read('.github/workflows/admin-deployment.yml'), /web-deployment.test.mjs/);
  assert.match(read('.github/workflows/shared-integration.yml'), /npm run check:i18n/);
});

test('commit checks retain fast guards while full checks remain available explicitly', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.match(read('.husky/pre-commit'), /npm run check:quick/);
  assert.doesNotMatch(scripts['check:quick'], /check:rust|cargo test|cargo nextest|lerna run check/);
  assert.match(scripts['check:quick'], /check:boundaries.*check-host.*test:typecheck.*cargo fmt/);
  assert.match(scripts.check, /check:rust/);
});

test('CI retains first-attempt evidence even when a timeout retry recovers', () => {
  for (const workflow of [validation, read('.github/workflows/computer-use.yml'),
    read('.github/workflows/website.yml')]) {
    assert.match(workflow, /if: always\(\)\s+uses: actions\/upload-artifact@v4/);
    assert.match(workflow, /include-hidden-files: true/);
    assert.match(workflow, /retention-days: 14/);
  }
  assert.match(validation, /python3 \.ci-tools\/scripts\/test-nextest.py/);
  assert.match(validation, /python \.ci-tools\/scripts\/test-nextest.py/);
  assert.doesNotMatch(validation, /cargo nextest run/);
  for (const app of ['desktop', 'website']) {
    const scripts = JSON.parse(read(`apps/${app}/package.json`)).scripts;
    const browserEntries = Object.entries(scripts).filter(([name]) => name.endsWith(':e2e'));
    assert.ok(browserEntries.length > 0);
    for (const [, command] of browserEntries) assert.match(command, /scripts\/test-playwright.mjs/);
  }
});
