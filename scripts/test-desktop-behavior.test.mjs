import assert from 'node:assert/strict';
import test from 'node:test';
import { behaviorTestArguments } from './test-desktop-behavior.mjs';

test('PR source changes use the dependency graph, including changed tests', () => {
  const args = behaviorTestArguments([
    { status: 'M', file: 'apps/desktop/src/feature.ts' },
    { status: 'A', file: 'apps/desktop/src/feature.test.ts' },
  ]);
  assert.equal(args[0], 'related');
  assert.deepEqual(args.slice(-2), ['src/feature.ts', 'src/feature.test.ts']);
  assert.ok(args.includes('--run'));
});

test('releases and changes outside a complete source graph retain full behavior coverage', () => {
  for (const changes of [[], [{ status: 'D', file: 'apps/desktop/src/feature.ts' }],
    [{ status: 'M', file: 'shared' }], [{ status: 'M', file: 'packages/i18n' }],
    [{ status: 'M', file: 'package-lock.json' }],
    [{ status: 'M', file: 'apps/desktop/scripts/vitest.config.ts' }]]) {
    assert.equal(behaviorTestArguments(changes)[0], 'run');
  }
});
