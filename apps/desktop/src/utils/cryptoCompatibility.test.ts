import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { createTotpEntry, generateTotp as desktopTotp, type TotpAlgorithm } from './totp';
import { generateTotp as webTotp } from '../../../web/src/totp';

const secureCrypto = globalThis.crypto;
afterEach(() => vi.unstubAllGlobals());

describe('UUIDs on secure and LAN HTTP origins', () => {
  it('preserves the native method and its receiver when available', () => {
    const id = '77692062-39cb-499e-b5ce-b1f4e79e48e4';
    const native = { randomUUID() { expect(this).toBe(native); return id; }, getRandomValues: vi.fn() };
    vi.stubGlobal('crypto', native);
    expect(randomUUID()).toBe(id);
    expect(native.getRandomValues).not.toHaveBeenCalled();
  });

  it('uses secure random bytes and creates unique UUID v4 values without randomUUID', () => {
    vi.stubGlobal('crypto', { getRandomValues: secureCrypto.getRandomValues.bind(secureCrypto) });
    const ids = Array.from({ length: 1000 }, randomUUID);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  });

  it('sets the UUID version and variant even when every random bit is set', () => {
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(255) });
    expect(randomUUID()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  it('does not replace a failed secure random source with weak randomness', () => {
    vi.stubGlobal('crypto', { getRandomValues() { throw new Error('Random source unavailable'); } });
    expect(randomUUID).toThrow('Random source unavailable');
  });
});

// RFC 6238 Appendix B: independent expected results for all supported hash algorithms.
const vectors = [
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
] as const;
const algorithms: TotpAlgorithm[] = ['SHA1', 'SHA256', 'SHA512'];
const secretLengths = [20, 32, 64];

function rfcSecret(length: number) {
  const ascii = '1234567890'.repeat(7).slice(0, length);
  const bits = [...ascii].map(char => char.charCodeAt(0).toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{1,5}/g) ?? [])
    .map(chunk => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(chunk.padEnd(5, '0'), 2)]).join('');
}

it.each([true, false])('matches RFC TOTP vectors on desktop and web, SubtleCrypto available: %s', async secure => {
  if (!secure) vi.stubGlobal('crypto', { getRandomValues: secureCrypto.getRandomValues.bind(secureCrypto) });
  for (const [index, algorithm] of algorithms.entries()) {
    const entry = createTotpEntry({ algorithm, secret: rfcSecret(secretLengths[index]),
      issuer: 'RFC', accountName: 'test', digits: 8, period: 30 });
    for (const vector of vectors) {
      expect(await desktopTotp(entry, vector[0] * 1000)).toBe(vector[index + 1]);
      expect(await webTotp(entry, vector[0] * 1000)).toBe(vector[index + 1]);
    }
  }
});
