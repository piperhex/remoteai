import type { AntigravityRequest } from '../../../shared/accounts/antigravityAccounts';
import { sample, sampleProvider } from '../../../shared/accounts/testing/antigravityAccount';
import { sliderProvider } from './antigravity-slider-provider';

export const calls: AntigravityRequest[] = [];
const params = new URLSearchParams(location.search);
export const stoppedComputer = { request: async (request: AntigravityRequest) => {
  if (request.action === 'list') return [{ ...sample, active: false, proxyRunning: false }];
  throw new Error('client.errorsCodexGui.turnOnProxyModeFirst');
} };
let accounts: (typeof sample)[] = params.has('saved') ? [sample] : [];
if (params.has('manyAccounts')) {
  accounts = Array.from({ length: 23 }, (_, index) => ({
    ...sample, id: 'antigravity_' + index.toString(16).padStart(32, '0'), email: `remote-${index}@example.test`,
  }));
}
let activeId: string | undefined;
export const managedProviders = () => accounts.map(account => ({
  ...(params.has('versionedModels') ? sliderProvider() : sampleProvider(account)), active: activeId === account.id,
}));
export const antigravityFixture = { request: async <T,>(request: AntigravityRequest): Promise<T> => {
  calls.push(request);
  let result: unknown;
  if (request.action === 'list') result = params.has('legacyHost') ? accounts : accounts.map(account => ({
    ...account, active: activeId === account.id, proxyRunning: !params.has('proxyOff'),
  }));
  if (request.action === 'activate' || request.action === 'deactivate') {
    if (params.has('proxyOff')) throw new Error('client.errorsCodexGui.turnOnProxyModeFirst');
    await new Promise(resolve => setTimeout(resolve, 250));
    activeId = request.action === 'activate' ? request.id : undefined;
  }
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
