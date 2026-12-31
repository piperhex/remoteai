// Explicit maintenance step only. The build and application never fetch reference data.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const source = process.argv[2];
if (!source) throw new Error('Pass the data directory of the pinned Dubias checkout.');
const data = new URL('../data/', import.meta.url);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function readVerified(name, expected) {
  const bytes = readFileSync(join(source, name));
  if (digest(bytes) !== expected) throw new Error('Unexpected SHA-256 for ' + name);
  return bytes;
}

const bank = JSON.parse(readVerified('unified_bank.json',
  '088010abf352b534fbfe208c9fa70e45672cd389f5b41aa8bbd7a1c3a50368bf'));
const detector = readVerified('shared_detector.bin',
  'fcb574e118f6ed1a5d60594284125d9fa9c69ff1dc286b7b94fd7bf162646fd2');

// These are the only fields read by the upstream scorer. Omit all source observations.
const models = bank.models.map(({ id, display_name, family, family_name, response_count }) =>
  ({ id, display_name, family, family_name, response_count }));
const metadata = JSON.stringify({ built_at: bank.built_at, models }) + '\n';
writeFileSync(new URL('models.json', data), metadata);
writeFileSync(new URL('detector.zlib', data), deflateSync(detector, { level: 9 }));
console.log({ models: models.length, metadataDigest: digest(metadata), detectorBytes: detector.length });
