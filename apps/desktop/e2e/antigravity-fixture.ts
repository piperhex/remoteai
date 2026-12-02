import type { AntigravityRequest } from '../../../shared/accounts/antigravityAccounts';

export const calls: AntigravityRequest[] = [];
const sample = { id: `antigravity_${'a'.repeat(32)}`, email: 'antigravity@example.test', plan: 'g1-pro-tier',
  usage: { models: [{ name: 'gemini-3.1-pro-high', remainingPercent: 60, resetsAt: '2026-12-06T08:00:00Z' }],
    windows: [
      { name: 'Gemini', window: '5h', remainingPercent: 80, resetsAt: '2026-12-02T11:00:00Z' },
      { name: 'Claude and GPT models', window: '5h', remainingPercent: 45, resetsAt: '2026-12-02T12:00:00Z' },
      { name: 'Gemini', window: 'weekly', remainingPercent: 60, resetsAt: '2026-12-06T08:00:00Z' },
      { name: 'Claude and GPT models', window: 'weekly', remainingPercent: 0, resetsAt: '2026-12-07T18:00:00Z' },
    ], credits: [{ kind: 'GOOGLE_ONE_AI', amount: 125 }] },
  models: ['gemini-3.1-pro-high', 'claude-sonnet-4-5'], updatedAt: '2026-12-01T00:00:00Z' };
let accounts: (typeof sample)[] = new URLSearchParams(location.search).has('saved') ? [sample] : [];
export const antigravityFixture = { request: async <T,>(request: AntigravityRequest): Promise<T> => {
  calls.push(request);
  let result: unknown;
  if (request.action === 'list') result = accounts;
  if (request.action === 'start') result = { loginId: 'fixture-session',
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=fixture-state' };
  if (request.action === 'submit') {
    if (request.callbackUrl !== 'http://localhost:8085/callback?state=fixture-state&code=fixture-code') {
      throw new Error('client.officialAccounts.stateMismatch');
    }
    accounts = [sample]; result = { id: sample.id };
  }
  if (request.action === 'delete') accounts = accounts.filter(account => account.id !== request.id);
  return structuredClone(result) as T;
} };
