const ENCODE_CHUNK = 16 * 1024;

export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += ENCODE_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + ENCODE_CHUNK));
  }
  return btoa(binary);
}

export function decodeBase64(value: string): ArrayBuffer {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0)).buffer;
}
