import { afterEach, expect, it, vi } from 'vitest';
import { createAccountTransports } from '../../../../../shared/remote-chat/client/guiAccounts';
import { runChecks } from '../../../../../shared/accounts/fingerprint/runChecks';
import { failureCode, isProgress, isSourceList, replaceResult, type FingerprintTransport, type Progress,
  type Request, type Result, type Target } from '../../../../../shared/accounts/fingerprint/protocol';

const account: Target = { kind: 'official', id: 'one', model: 'example' };
const provider: Target = { kind: 'provider', id: 'one', model: 'example' };
const running: Progress = { phase: 'running', samples: [], failure: null, analysis: null };
const samples = [301, 305, 310].map(count => ({ count, expectedCount: count, failure: null }));
const complete: Progress = { ...running, phase: 'complete', samples, analysis: {
  referenceDate: '2026-12-18', usedSamples: 3,
  candidates: [{ name: 'example', family: 'example', model: 'example', score: 1, probability: null }],
} };
const cancelled: Progress = { ...running, phase: 'cancelled' };

function start(request: (body: Request) => Promise<Progress>) {
  const stop = new AbortController();
  const dispose = new AbortController();
  const results: Result[] = [];
  const transport: FingerprintTransport = { request: <T>(body: Request) => request(body) as Promise<T> };
  const done = runChecks({ transport, signal: stop.signal, disposed: dispose.signal,
    update: result => results.push(result) }, [account, provider]);
  return { done, stop, dispose, results };
}
afterEach(() => vi.useRealTimers());

it('rejects duplicate or incompatible source choices from older hosts', () => {
  const source = { ...account, name: 'Account', models: [account.model] };
  expect(isSourceList([source])).toBe(true);
  expect(isSourceList([source, source])).toBe(false);
  expect(isSourceList([{ ...source, models: [] }])).toBe(false);
});

it('never displays a completed match with missing samples or invalid confidence', () => {
  expect(isProgress(complete)).toBe(true);
  expect(isProgress({ ...complete, samples: samples.slice(1) })).toBe(false);
  expect(isProgress({ ...complete, samples: [{ ...samples[0], count: -1 }, ...samples.slice(1)] })).toBe(false);
  const analysis = complete.analysis!;
  const candidates = [{ ...analysis.candidates[0], probability: 1.5 }];
  expect(isProgress({ ...complete, analysis: { ...analysis, candidates } })).toBe(false);
});

it('keeps comparisons separate for each source and model, replacing only the one rechecked', () => {
  const other = { ...account, model: 'another' };
  const results = [{ target: account }, { target: provider }, { target: other }];
  expect(replaceResult(results, { target: account, progress: complete }))
    .toEqual([{ target: account, progress: complete }, { target: provider }, { target: other }]);
});

it('routes a remote check to the chosen computer without adding any provider configuration', async () => {
  const send = vi.fn(async () => running);
  const request = { action: 'start' as const, runId: 'run', target: provider };
  await createAccountTransports(send as <T>() => Promise<T>).modelFingerprint.request(request);
  expect(send).toHaveBeenCalledExactlyOnceWith({ operation: 'modelFingerprint', request });
});

it('keeps status single-flight and starts the next target only after completion', async () => {
  vi.useFakeTimers();
  let resolve!: (value: Progress) => void;
  const slow = new Promise<Progress>(done => { resolve = done; });
  const request = vi.fn(async (body: Request) => {
    if (body.action === 'status') return slow;
    return body.action === 'start' && body.target === account ? running : complete;
  });
  const batch = start(request);
  await vi.advanceTimersByTimeAsync(6000);
  expect(request.mock.calls.map(([body]) => body.action)).toEqual(['start', 'status']);
  resolve(complete);
  await batch.done;
  expect(request.mock.calls.map(([body]) => body.action)).toEqual(['start', 'status', 'start']);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels a still-starting job as soon as it is acknowledged and skips queued targets', async () => {
  const request = vi.fn(async (body: Request) => body.action === 'start' ? running : cancelled);
  const batch = start(request);
  batch.stop.abort();
  await batch.done;
  const [first, second] = request.mock.calls.map(([call]) => call);
  expect(request).toHaveBeenCalledTimes(2);
  expect(first).toMatchObject({ action: 'start', target: account });
  expect(second).toEqual({ action: 'cancel', runId: first.action === 'start' && first.runId });
  expect(batch.results.at(-1)).toEqual({ target: provider, progress: cancelled });
});

it('clears timers and cancels the active check on unmount', async () => {
  vi.useFakeTimers();
  const request = vi.fn(async (body: Request) => body.action === 'start' ? running : cancelled);
  const batch = start(request);
  await vi.advanceTimersByTimeAsync(10);
  batch.dispose.abort();
  batch.stop.abort();
  await batch.done;
  expect(request.mock.calls.map(([body]) => body.action)).toEqual(['start', 'cancel']);
  expect(vi.getTimerCount()).toBe(0);
});

it('never resends an uncertain submission or returns raw transport errors', async () => {
  const request = vi.fn(async (_body: Request) => { throw new Error('https://example.test?key=secret'); });
  const batch = start(request);
  await batch.done;
  expect(request.mock.calls.map(([body]) => body.action)).toEqual(['start', 'cancel']);
  expect(JSON.stringify(batch.results)).not.toContain('secret');
  expect(batch.results[1].progress?.failure).toBe('disconnected');
  expect(batch.results.at(-1)?.progress?.phase).toBe('cancelled');
  expect(failureCode(new Error('Busy'))).toBe('busy');
});

it('rejects a generic response from an incompatible computer and stops the queue', async () => {
  const request = vi.fn(async () => ({ ok: true } as unknown as Progress));
  const batch = start(request);
  await batch.done;
  expect(request.mock.calls).toHaveLength(2);
  expect(batch.results[1].progress?.failure).toBe('disconnected');
  expect(batch.results.at(-1)?.progress?.phase).toBe('cancelled');
});
