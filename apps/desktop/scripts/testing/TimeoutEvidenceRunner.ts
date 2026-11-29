import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { VitestTestRunner } from 'vitest/runners';
import type { RunnerTestCase } from 'vitest';

// Persist each failure before Vitest starts another attempt. Native reporters retain
// their usual output; this journal also survives a later worker crash or cancellation.
export default class TimeoutEvidenceRunner extends VitestTestRunner {
  private errorCounts = new Map<string, number>();

  onAfterRetryTask(test: RunnerTestCase, options: { retry: number; repeats: number }) {
    const errors = test.result?.errors ?? [];
    const newErrors = errors.slice(this.errorCounts.get(test.id) ?? 0);
    this.errorCounts.set(test.id, errors.length);
    if (!newErrors.length && options.retry === 0) return;
    const directory = process.env.TEST_DIAGNOSTICS_DIR
      || resolve(this.config.root, '../../.codex-tmp/ci-tests/vitest');
    mkdirSync(directory, { recursive: true });
    const record = {
      file: test.file.filepath, name: test.fullName, id: test.id,
      attempt: options.retry + 1, state: test.result?.state,
      errors: newErrors.map(error => ({ name: error.name, message: error.message, stack: error.stack })),
    };
    appendFileSync(resolve(directory, `attempts-${process.pid}.jsonl`), `${JSON.stringify(record)}\n`);
    if (options.retry === 0) console.error(`[first failure retained] ${test.fullName}`);
    if (options.retry > 0 && test.result?.state === 'pass') {
      console.warn(`[flaky: recovered after timeout] ${test.fullName}`);
    }
  }
}
