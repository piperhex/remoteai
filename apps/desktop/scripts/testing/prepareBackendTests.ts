import { beforeAll } from 'vitest';

const MODULE_PREPARATION_TIMEOUT_MS = 60_000;

// Transform the API's dependency graph before the timed behavior scenarios and
// before fake timers are installed. Each suite still resets modules before each
// test so desktop/hosted runtime detection observes that test's own globals.
export function prepareBackendTests() {
  beforeAll(async () => { await import('../../src/api/backend'); }, MODULE_PREPARATION_TIMEOUT_MS);
}
