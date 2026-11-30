import { randomUUID } from '../../../shared/crypto/randomUUID';
import { createTotpEntry, generateTotp } from '../src/utils/totp';
import { generateTotp as webTotp } from '../../web/src/totp';
import { readPortMappings } from '../../../shared/port-mapping/settings';

export async function checkCrypto() {
  const ids = Array.from({ length: 256 }, randomUUID);
  const entry = createTotpEntry({ issuer: 'RFC', accountName: 'test',
    secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', algorithm: 'SHA1', digits: 8, period: 30 });
  const storage = { getItem: () => JSON.stringify([{ remotePort: 8080, localPort: 8081 }]), setItem() {} };
  return { ids, desktopCode: await generateTotp(entry, 59_000), webCode: await webTotp(entry, 59_000),
    mappingId: readPortMappings('lan', storage)[0]?.id };
}
