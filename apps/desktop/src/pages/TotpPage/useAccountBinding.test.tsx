// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_TOTP, CHATGPT_ISSUER, type TotpEntry } from '../../../../../shared/totp/accountBinding';
import { useAccountBinding, type BindingPrompt } from '../../../../../shared/totp/useAccountBinding';

const email = 'alex@example.test';
const empty = { alias: 'Personal', password: 'fixture', phoneNumber: '5550101', totpSecret: '' };
const account = { id: 'id', email, note: 'Original', expiresAt: '2030-03-10', privateDetails: empty };
const entry: TotpEntry = {
  ...ACCOUNT_TOTP, issuer: CHATGPT_ISSUER, id: 'key', accountName: email, secret: 'JBSWY3DPEHPK3PXP',
  createdAt: '2026-04-30T13:00:00Z', updatedAt: '2026-04-30T13:00:00Z', chatGptBinding: 'pending',
};
type Options = Parameters<typeof useAccountBinding>[0];
const setup = () => ({
  accounts: [account], entries: [entry], scope: 'first',
  refresh: vi.fn<Options['refresh']>().mockResolvedValue(account),
  save: vi.fn<Options['save']>().mockResolvedValue(true),
  updateEntry: vi.fn<Options['updateEntry']>(),
  onLinked: vi.fn(),
});
let prompt: BindingPrompt | null;
let root: Root;
let options: ReturnType<typeof setup>;

function Probe(props: Options) {
  prompt = useAccountBinding(props).prompt;
  return null;
}
async function render(overrides: Partial<Options> = {}) {
  await act(async () => root.render(<Probe {...options} {...overrides} />));
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  options = setup();
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('linking an independent key to an account note', () => {
  it('keeps the key independent when declined and never contacts the account', async () => {
    await act(async () => prompt!.keepSeparate());
    expect(options.refresh).not.toHaveBeenCalled();
    expect(options.save).not.toHaveBeenCalled();
    const [id, draft] = options.updateEntry.mock.calls[0];
    expect(id).toBe(entry.id);
    expect(draft).not.toHaveProperty('chatGptBinding');
    expect(draft.secret).toBe(entry.secret);
    await render({ entries: [{ ...draft, id, createdAt: entry.createdAt, updatedAt: entry.updatedAt }] });
    expect(prompt).toBeNull();
  });

  it('writes once, preserving even details edited while the question was open', async () => {
    const latest = { ...account, note: 'Updated', privateDetails: { ...empty, alias: 'Updated alias' } };
    options.refresh.mockResolvedValue(latest);
    await act(async () => { await Promise.all([prompt!.confirm(), prompt!.confirm()]); });
    expect(options.refresh).toHaveBeenCalledTimes(1);
    expect(options.save).toHaveBeenCalledTimes(1);
    expect(options.save).toHaveBeenCalledWith(account.id, { note: latest.note, expiresAt: latest.expiresAt,
      privateDetails: { ...latest.privateDetails, totpSecret: entry.secret } });
    expect(options.updateEntry).toHaveBeenCalledWith(entry.id, { ...entry, chatGptBinding: 'linked' });
    expect(options.onLinked).toHaveBeenCalledTimes(1);
  });

  it('handles idempotent confirmation without a second account write', async () => {
    options.refresh.mockResolvedValue({ ...account, privateDetails: { ...empty, totpSecret: entry.secret } });
    await act(async () => prompt!.confirm());
    expect(options.save).not.toHaveBeenCalled();
    expect(options.onLinked).toHaveBeenCalledOnce();
  });

  it.each([null, { ...account, id: 'different' }, { ...account, email: 'changed@example.test' },
    { ...account, metadataEditable: false }, { ...account, accountSource: 'claudeCode' },
    { ...account, privateDetails: { ...empty, totpSecret: 'GEZDGNBVGY3TQOJQ' } },
  ])('rechecks the identity, permissions and the existing secret on confirmation %#', async fresh => {
    options.refresh.mockResolvedValue(fresh);
    await act(async () => prompt!.confirm());
    expect(options.save).not.toHaveBeenCalled();
    expect(options.updateEntry).not.toHaveBeenCalled();
    expect(prompt?.failed).toBe(true);
  });

  it('leaves the key pending on failure and allows an explicit retry', async () => {
    options.save.mockRejectedValueOnce(new Error('offline'));
    await act(async () => prompt!.confirm());
    expect(prompt).toMatchObject({ failed: true, busy: false });
    expect(options.updateEntry).not.toHaveBeenCalled();
    await act(async () => prompt!.confirm());
    expect(options.updateEntry).toHaveBeenCalledOnce();
    expect(prompt?.failed).toBe(false);
  });

  it.each([{ scope: 'second' }, { entries: [] }, { accounts: [] },
    { entries: [{ ...entry, secret: 'GEZDGNBVGY3TQOJQ' }] },
    { accounts: [account, { ...account, id: 'other' }] },
  ])('drops stale confirmation while refreshing the target %#', async changed => {
    let complete!: (value: typeof account) => void;
    options.refresh.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    let writing!: Promise<void>;
    await act(async () => { writing = prompt!.confirm(); });
    expect(prompt?.busy).toBe(true);
    await act(async () => prompt!.keepSeparate());
    await render(changed);
    await act(async () => { complete(account); await writing; });
    expect(options.save).not.toHaveBeenCalled();
    expect(options.updateEntry).not.toHaveBeenCalled();
    expect(options.onLinked).not.toHaveBeenCalled();
  });
});
