import type { AntigravityRequest } from '../../../shared/accounts/antigravityAccounts';

export const calls: AntigravityRequest[] = [];
const sample = { id: `antigravity_${'a'.repeat(32)}`, email: 'antigravity@example.test', plan: 'g1-pro-tier',
  models: ['gemini-3.1-pro-high', 'claude-sonnet-4-5'], updatedAt: '2026-12-01T00:00:00Z' };
let accounts = [sample];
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
