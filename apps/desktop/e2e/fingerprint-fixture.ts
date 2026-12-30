import type { Candidate, Progress, Request, Source, Target } from '../../../shared/accounts/fingerprint/protocol';

const params = new URLSearchParams(location.search);
const web = location.pathname.includes('official-accounts-web');
const host = params.has('remote') ? 'Office PC' : 'Work PC';
const models = ['gpt-5.6-sol', 'gpt-5.6-terra'];
const sources: Source[] = [
  { kind: 'official', id: web ? 'mock-codex' : 'demo-1', name: web ? 'codex@example.test' : 'alex.chen@example.com',
    model: models[0], models },
  { kind: 'provider', id: 'relay', name: 'Atlas API', model: 'atlas-chat', models: ['atlas-chat', 'atlas-pro'] },
  ...(!web ? [{ kind: 'official' as const, id: 'demo-2', name: 'studio@northwind.dev',
    model: models[0], models }] : []),
];
if (params.has('many')) {
  for (let i = 1; i <= 24; i++) {
    sources.push({ kind: 'provider', id: 'sample-' + i, name: 'Cloud API ' + i, model: 'chat-' + i,
      models: Array.from({ length: 20 }, (_, index) => 'chat-' + (index + i)) });
  }
}

function candidates(target: Target): Candidate[] {
  const alternate = target.kind === 'provider';
  const probabilities = alternate ? [.719, .21, .043, .015, .008] : [.912, .051, .018, .012, .005];
  return ['gpt-5.6-sol', 'gpt-5.6-terra', 'claude-haiku-4.5', 'claude-sonnet-4.6', 'claude-opus-4.7']
    .map((name, index, labels) => {
      const model = index < 2 && alternate ? labels[1 - index] : name;
      return { model, name: model, family: index < 2 ? 'GPT' : 'Claude',
        score: [5.84, 3.97, 2.1, 1.67, 1.55][index] - (alternate ? .37 : 0),
        probability: params.has('extreme') ? [.9999999, 4e-8, 3e-8, 2e-8, 1e-8][index] : probabilities[index] };
    });
}

const jobs = new Map<string, { target: Target; samples: number; stopped: boolean }>();
const calls: Request[] = [];
Object.assign(window, { fingerprintCalls: calls });

export const fingerprintFixture = {
  async request(request: Request): Promise<Source[] | Progress> {
    calls.push(request);
    if (request.action === 'list') return sources;
    if (request.action === 'start') {
      jobs.set(request.runId, { target: request.target, samples: 0, stopped: false });
    }
    const job = jobs.get(request.runId);
    if (!job) throw new Error('expired');
    if (request.action === 'cancel') job.stopped = true;
    if (request.action === 'status' && !job.stopped) job.samples++;
    const quota = params.has('quota') && job.samples === 1;
    const done = job.samples === 3;
    return {
      phase: job.stopped ? 'cancelled' : quota ? 'failed' : done ? 'complete' : 'running',
      failure: quota ? 'quota' : null,
      samples: [302, 312, 316].slice(0, job.samples).map(count => ({
        count: quota ? 0 : count, expectedCount: count, failure: quota ? 'quota' : null,
      })),
      analysis: done ? { referenceDate: '2026-12-18T17:45:14.810Z', usedSamples: 3,
        candidates: candidates(job.target) } : null,
    };
  },
};

export const fixtureDevice = { deviceId: 'test-pc', name: host, online: true, platform: 'Windows' };
export const desktopChatConnection = (_identity: unknown, _deviceId: string, events: { ready(): void }) => ({
  capabilitiesKnown: true, start: events.ready, stop() {}, retryNow() {},
  request: (method: string, body: { operation: string; request: Request }) => {
    if (method !== 'request' || body.operation !== 'modelFingerprint') throw new Error('Unexpected request');
    return fingerprintFixture.request(body.request);
  },
});
