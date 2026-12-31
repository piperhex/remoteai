import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkI18nWorkspace } from './i18n-workspace.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'remoteai-i18n-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, data) => {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(data));
  };
  const name = '@remoteai/i18n';
  const language = { name, version: '1.2.3' };
  const consumer = { dependencies: { [name]: language.version } };
  const packages = {
    'packages/i18n': language,
    'node_modules/@remoteai/i18n': { link: true, resolved: 'packages/i18n' },
    'apps/desktop': consumer,
    'apps/website': consumer,
  };
  write('packages/i18n/package.json', language);
  write('apps/desktop/package.json', consumer);
  write('apps/website/package.json', consumer);
  write('package-lock.json', { packages });
  return { check: () => checkI18nWorkspace(root), write, packages };
}

test('a submodule-only upgrade identifies both stale consumers before npm ci', t => {
  const { check, write } = fixture(t);
  assert.doesNotThrow(check);
  write('packages/i18n/package.json', { name: '@remoteai/i18n', version: '1.2.4' });
  assert.throws(check, error => {
    assert.match(error.message, /@remoteai\/i18n@1\.2\.4/);
    assert.match(error.message, /apps\/desktop\/package.json specifies 1\.2\.3/);
    assert.match(error.message, /apps\/website\/package.json specifies 1\.2\.3/);
    return true;
  });
});

test('a stale lock entry or a missing workspace link fails even with current manifests', t => {
  const { check, write, packages } = fixture(t);
  for (const entry of Object.keys(packages)) {
    write('package-lock.json', { packages: { ...packages, [entry]: {} } });
    assert.throws(check, /package-lock\.json/, entry);
  }
});
