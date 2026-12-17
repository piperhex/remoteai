import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_TOTP, CHATGPT_ISSUER, planAccountLinks, resolveTotpDraft, withAccountPreset,
  type TotpDraft,
} from '../../../../../shared/totp/accountBinding';
import { createTotpEntry, normalizeTotpVault, parseOtpAuthUri } from '../../utils/totp';
import { DEMO_ACCOUNTS } from '../../demo';
import { toBoundTotpEntries } from './boundEntries';

const email = 'alex@example.test';
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const custom: TotpDraft = { issuer: CHATGPT_ISSUER, accountName: email, secret, ...ACCOUNT_TOTP };
const pending = createTotpEntry(withAccountPreset(custom, true), 'pending');
const account = { ...DEMO_ACCOUNTS[0], email: ' Alex@EXAMPLE.test ', agentIdentity: false,
  metadataEditable: true, official: false };
const other = { ...account, id: 'other' };
const plan = (entries = [pending], accounts = [account]) => planAccountLinks(entries, accounts);

describe('the ChatGPT service preset', () => {
  it('keeps custom, legacy and imported service names independent until explicitly selected', () => {
    const imported = parseOtpAuthUri('otpauth://totp/ChatGPT:' + email + '?secret=' + secret);
    expect(resolveTotpDraft(custom, imported)).toEqual(custom);
    const legacy = normalizeTotpVault([createTotpEntry(imported)])!;
    expect(plan(legacy.entries).prompts).toEqual([]);
    const declined = withAccountPreset(pending, false);
    expect(declined).not.toHaveProperty('chatGptBinding');
    expect(plan([createTotpEntry(declined)]).badges.size).toBe(0);
  });

  it('can fill a missing email from a QR code without silently redirecting a chosen account', () => {
    const imported = { ...custom, issuer: 'OpenAI' };
    expect(resolveTotpDraft({ ...pending, accountName: '' }, imported)).toEqual({
      ...custom, chatGptBinding: 'pending',
    });
    expect(resolveTotpDraft(pending, { ...imported, accountName: 'other@example.test' }))
      .toBe('client.totpBinding.mismatch');
    expect(resolveTotpDraft({ ...pending, accountName: 'alex' })).toBe('client.totpBinding.invalidEmail');
    expect(resolveTotpDraft({ ...pending, secret: 'A'.repeat(513) })).toBe('client.settings.invalid2faKeyFormat');
  });

  it('rejects parameters that would generate different codes in the account note', () => {
    for (const changed of [{ period: 60 }, { algorithm: 'SHA256' as const }, { digits: 8 as const }]) {
      expect(resolveTotpDraft(pending, { ...custom, ...changed })).toBe('client.totpBinding.unsupported');
      expect(plan([{ ...pending, ...changed }]).prompts).toEqual([]);
      expect(resolveTotpDraft(custom, { ...custom, ...changed })).toEqual({ ...custom, ...changed });
    }
    expect(() => parseOtpAuthUri('otpauth://totp/A?secret=' + secret + '&digits=7')).toThrow();
  });

  it('survives a restart and only proposes the matching editable ChatGPT account', () => {
    const entries = normalizeTotpVault(JSON.parse(JSON.stringify([pending])))!.entries;
    expect(plan(entries, []).badges.get(pending.id)).toBe('pending');
    const ignored = [{ ...other, agentIdentity: true }, { ...other, email: 'different@example.test' },
      { ...other, accountSource: 'claudeCode' }, { ...other, accountSource: 'antigravity' }];
    expect(plan(entries, ignored).prompts).toEqual([]);
    expect(plan(entries, [...ignored, account]).prompts).toEqual([{ entry: pending, account }]);
    const official = { ...account, official: true, accountSource: 'codex' as const };
    expect(plan(entries, [official]).prompts).toEqual([{ entry: pending, account: official }]);
    const locked = plan(entries, [{ ...account, metadataEditable: false }]);
    expect(locked.prompts).toEqual([]);
    expect(locked.badges.get(pending.id)).toBe('readOnly');
  });

  it('does not guess between multiple accounts or multiple keys for one email', () => {
    const second = { ...pending, id: 'second', accountName: email.toUpperCase() };
    for (const result of [plan([pending], [account, other]), plan([pending, second])]) {
      expect(result.prompts).toEqual([]);
      expect(result.badges.get(pending.id)).toBe('ambiguous');
    }
  });

  it('does not overwrite another secret or duplicate an already bound code', () => {
    const withSecret = (totpSecret: string) => ({ ...account,
      privateDetails: { ...account.privateDetails, totpSecret } });
    const taken = plan([pending], [withSecret('JBSWY3DPEHPK3PXP')]);
    expect(taken.prompts).toEqual([]);
    expect(taken.badges.get(pending.id)).toBe('occupied');
    const malformed = JSON.parse(JSON.stringify({ ...account, privateDetails: { totpSecret: {} } }));
    expect(plan([pending], [malformed]).badges.get(pending.id)).toBe('occupied');
    const target = withSecret(secret.toLowerCase() + '==');
    const bound = plan([pending], [target]);
    expect(bound.prompts).toEqual([]);
    expect(bound.badges.get(pending.id)).toBe('bound');
    expect(toBoundTotpEntries([target], bound.boundAccountIds)).toEqual([]);
    expect(toBoundTotpEntries([target], plan([], [target]).boundAccountIds)).toHaveLength(1);
    const legacy = { ...target, accountSource: 'claudeCode' as const };
    expect(toBoundTotpEntries([legacy], plan([pending], [legacy]).boundAccountIds)).toHaveLength(1);
    expect(plan([{ ...pending, chatGptBinding: 'linked' }]).prompts).toEqual([]);
  });
});
