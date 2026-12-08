import { expect, it } from 'vitest';
import { canRetryDownload, DownloadRetry } from '../../../../shared/remote-chat/downloadRetry';
import { BulkError } from '../../../../shared/remote-chat/bulkLimits';
import { parseRetryFields, retrySettingsStore } from '../../../../shared/downloads/retrySettings';
import { DownloadCancelled } from '../../../../shared/remote-chat/fileDownload';
import { DownloadPolicyError } from '../../../../shared/remote-chat/policy';

it('retries 100 times at one-second intervals and isolates the budgets of separate tasks', () => {
  const retries = new DownloadRetry();
  expect(retries.attempt('first')).toBe(0);
  expect(Array.from({ length: 100 }, () => retries.next('first'))).toEqual(Array(100).fill(1000));
  expect(retries.next('first')).toBeUndefined();
  expect(retries.attempt('first')).toBe(100);
  expect(retries.next('second')).toBe(1000);
  retries.clear('first');
  expect(retries.attempt('first')).toBe(0);
  expect(retries.next('first')).toBe(1000);
});

it('schedules subsequent failures with the saved settings, including zero retries', () => {
  const values = new Map<string, string>();
  const settings = retrySettingsStore({ getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); } });
  const retry = new DownloadRetry();
  settings.save({ maxRetries: 2, intervalSeconds: 3 });
  expect(retry.next('job', settings.read())).toBe(3000);
  expect(retry.next('job', settings.read())).toBe(3000);
  expect(retry.next('job', settings.read())).toBeUndefined();
  settings.save({ maxRetries: 0, intervalSeconds: 1 });
  expect(retry.next('other', settings.read())).toBeUndefined();
  for (const input of [['', '1'], ['1.5', '1'], ['0', '0'], ['1', '2147484']]) {
    expect(parseRetryFields(input[0], input[1])).toBeNull();
  }
});

it('retries temporary failures without retrying cancellation, corruption, policy or full storage', () => {
  for (const error of [new Error('timeout'), new BulkError('PATH_UNAVAILABLE'),
    new BulkError('EPOCH_EXPIRED'), new BulkError('RESOURCE_LIMIT')]) expect(canRetryDownload(error)).toBe(true);
  for (const error of [new DownloadCancelled(), new DownloadPolicyError('denied'),
    new BulkError('INTEGRITY_FAILED'), new BulkError('REPLAY'), new BulkError('SOURCE_CHANGED'),
    new BulkError('STORAGE_FAILED'), new BulkError('CANCELLED'), new DOMException('full', 'QuotaExceededError')]) {
    expect(canRetryDownload(error)).toBe(false);
  }
});
