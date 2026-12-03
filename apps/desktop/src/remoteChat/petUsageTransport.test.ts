import { expect, it, vi } from 'vitest';
import { createRemotePetUsageClient } from '../../../../shared/remote-chat/client/petUsage';
import { UNSUPPORTED_OPERATION } from '../../../../shared/remote-chat/client/historyReader';
import { PET_USAGE_READ, PET_USAGE_REFRESH } from '../../../../shared/companionPet/usage';

const quota = { kind: 'quota', primary: { remaining: 75, resetsAt: 123, minutes: 300 },
  secondary: { remaining: 60, resetsAt: null, minutes: 10080 }, credits: 2 };
const usageSummary = { totalTokens: 123456, estimatedCostUsd: 1.25,
  primaryRemainingPercent: 55, primaryRemainingAggregated: false, providerEstimatedCost: null };

it('reads and refreshes pet usage through independent requests', async () => {
  const request = vi.fn(async () => quota);
  const basic = vi.fn(async () => usageSummary);
  const source = createRemotePetUsageClient(request, basic, () => 0);
  expect(await source.read()).toEqual({ ...quota, provider: undefined });
  expect(await source.refresh()).toEqual({ ...quota, provider: undefined });
  expect(request.mock.calls).toEqual([[PET_USAGE_READ], [PET_USAGE_REFRESH]]);
  expect(basic).not.toHaveBeenCalled();
});

it('falls back only once per connected host generation when older hosts do not support pet usage', async () => {
  let generation = 0;
  const request = vi.fn(async () => { throw new Error(UNSUPPORTED_OPERATION); });
  const basic = vi.fn(async () => usageSummary);
  const source = createRemotePetUsageClient(request, basic, () => generation);
  expect(await source.read()).toEqual({ kind: 'basic', remaining: 55, aggregated: false, tokens: 123456, cost: 1.25 });
  await source.refresh();
  expect(request.mock.calls).toEqual([[PET_USAGE_READ]]);
  expect(basic).toHaveBeenCalledTimes(2);
  generation += 1;
  await source.read();
  expect(request.mock.calls).toEqual([[PET_USAGE_READ], [PET_USAGE_READ]]);
});

it('surfaces transient failures and falls back to the new read when only refresh is unsupported', async () => {
  const request = vi.fn(async (operation: string) => {
    if (operation === PET_USAGE_REFRESH) throw new Error(UNSUPPORTED_OPERATION);
    return quota;
  });
  const basic = vi.fn(async () => usageSummary);
  const source = createRemotePetUsageClient(request, basic, () => 0);
  request.mockRejectedValueOnce(new Error('Connection unavailable'));
  await expect(source.read()).rejects.toThrow('Connection unavailable');
  expect(basic).not.toHaveBeenCalled();
  await source.refresh();
  await source.refresh();
  expect(request.mock.calls).toEqual([[PET_USAGE_READ], [PET_USAGE_REFRESH], [PET_USAGE_READ], [PET_USAGE_READ]]);
  expect(basic).not.toHaveBeenCalled();
});
