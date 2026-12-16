import { zlibSync } from 'fflate';
import { nodeZlib } from '../digest/node-zlib';

/**
 * The zlib (RFC 1950) stream of `data`, deflated synchronously. Uses Node's native `zlib` when
 * available (via `process.getBuiltinModule`, keeping browser bundles free of Node imports) and
 * falls back to `fflate` everywhere else.
 */
export function zlibCompress(data: Uint8Array): Uint8Array {
	const deflate = nodeZlib()?.deflateSync;
	if (deflate) {
		const out = deflate(data);
		return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
	}
	return zlibSync(data);
}
