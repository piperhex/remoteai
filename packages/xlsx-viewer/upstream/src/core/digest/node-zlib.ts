/** The parts of Node's `zlib` the shared checksum and inflate paths use. */
export interface NodeZlib {
	crc32?: (data: Uint8Array, value?: number) => number;
	inflateRawSync?: (data: Uint8Array, options: { maxOutputLength: number }) => Uint8Array;
	deflateSync?: (data: Uint8Array) => Uint8Array;
	deflateRawSync?: (data: Uint8Array, options?: { level?: number }) => Uint8Array;
}

let zlib: NodeZlib | undefined | null = null;

/**
 * Node's built-in `zlib` where the runtime exposes it through `process.getBuiltinModule` (Node,
 * Bun, Deno), read once; undefined in browsers, so their bundles carry no Node import.
 */
export function nodeZlib(): NodeZlib | undefined {
	if (zlib === null) {
		try {
			zlib = (
				globalThis as { process?: { getBuiltinModule?: (id: string) => NodeZlib | undefined } }
			).process?.getBuiltinModule?.('node:zlib');
		} catch {
			zlib = undefined;
		}
	}
	return zlib ?? undefined;
}
