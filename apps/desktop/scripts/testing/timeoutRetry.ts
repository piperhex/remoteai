// Match Vitest's own test/hook deadlines, not assertion failures mentioning timeouts.
export const vitestTimeoutPattern = /^(?:Test|Hook) timed out in \d+ms\./;

export const ciTimeoutRetry = { count: 1, condition: vitestTimeoutPattern };
