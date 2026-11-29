// Playwright assertion deadlines are assertion failures. Only runner deadlines or
// action/navigation TimeoutErrors qualify; never match arbitrary "timeout" text.
const actionTimeout = /^(?:TimeoutError: )?(?:[\w.]+: )?Timeout \d+ms exceeded\./;

export function isBrowserTimeout(test) {
  if (test.expectedStatus !== 'passed') return false;
  return test.status === 'timedOut' || (test.status === 'failed' && test.errors.length > 0
    && test.errors.every(error => actionTimeout.test(error.message ?? '')));
}

export function browserRetryPlan(report) {
  const timedOut = report.cases.filter(isBrowserTimeout);
  const permanentFailure = report.errors.length > 0 || report.cases.some(test =>
    test.status !== test.expectedStatus && !isBrowserTimeout(test));
  return { timedOut, permanentFailure };
}

export function browserRetryPassed(report, selected) {
  return report.status === 'passed' && report.errors.length === 0 && selected.every(test =>
    report.cases.some(result => result.id === test.id && result.status === 'passed'));
}
