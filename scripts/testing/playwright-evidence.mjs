import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function browserCase(test, result) {
  return {
    id: test.id, name: test.titlePath().join(' > '), expectedStatus: test.expectedStatus,
    status: result?.status ?? 'notRun', errors: result?.errors ?? [], attachments: result?.attachments ?? [],
  };
}

export default class PlaywrightEvidence {
  directory = process.env.PW_CI_ATTEMPT_DIR;
  errors = [];

  onBegin(_config, suite) {
    this.suite = suite;
    mkdirSync(this.directory, { recursive: true });
  }

  onTestEnd(test, result) {
    appendFileSync(join(this.directory, 'events.jsonl'), `${JSON.stringify(browserCase(test, result))}\n`);
  }

  onError(error) { this.errors.push(error); }

  onEnd(result) {
    const cases = this.suite?.allTests().map(test => browserCase(test, test.results.at(-1))) ?? [];
    writeFileSync(join(this.directory, 'results.json'), JSON.stringify({ ...result, errors: this.errors, cases }, null, 2));
  }
}
