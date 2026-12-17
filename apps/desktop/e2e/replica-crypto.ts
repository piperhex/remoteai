import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { inflateRawSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const { keyPair, SessionCipher } = require('../../../shared/remote-chat/cipher') as
  typeof import('../../../shared/remote-chat/cipher');
const { isCompressedPacket } = require('../../../shared/remote-chat/compressedPackets') as
  typeof import('../../../shared/remote-chat/compressedPackets');
const { compressedPacketBody } = require('../../../shared/remote-chat/packetCompression') as
  typeof import('../../../shared/remote-chat/packetCompression');

type Operation = { kind: 'encrypt'; text: string } | { kind: 'decrypt'; payload: string };
interface Input {
  request: { secret: number[]; publicKey: string; sessionId: string; desktop: boolean };
  id: string;
  operations: Operation[];
}

function processPacket(cipher: InstanceType<typeof SessionCipher>, input: Operation) {
  if (input.kind === 'encrypt') return cipher.encrypt(input.text);
  if (!isCompressedPacket(input.payload)) return cipher.decrypt(input.payload);
  const packet = cipher.decryptCompressed(input.payload);
  if (!packet) return null;
  const { length, bytes } = compressedPacketBody(packet);
  const text = inflateRawSync(bytes, { maxOutputLength: length });
  if (text.length !== length) throw new Error('Invalid packet length');
  return text.toString('utf8');
}

/** The bundled desktop app calls Tauri for packet crypto. Use the compatible JS codec on the fixture host. */
export function replicaCrypto() {
  const sessions = new Map<string, InstanceType<typeof SessionCipher>>();
  return (command: string, raw: unknown) => {
    const input = raw as Input;
    if (command === 'remote_chat_crypto_keypair') {
      const { secret, publicKey } = keyPair(randomBytes);
      return { publicKey, secret: [...secret] };
    }
    if (command === 'remote_chat_crypto_open') {
      const id = randomUUID();
      sessions.set(id, new SessionCipher({ ...input.request, secret: Uint8Array.from(input.request.secret) }));
      return id;
    }
    const cipher = sessions.get(input.id);
    if (!cipher) throw new Error('Missing fixture session');
    if (command === 'remote_chat_crypto_batch') return input.operations.map(op => processPacket(cipher, op));
    if (command === 'remote_chat_crypto_close') {
      cipher.destroy();
      sessions.delete(input.id);
      return;
    }
    throw new Error('Unexpected packet operation');
  };
}
