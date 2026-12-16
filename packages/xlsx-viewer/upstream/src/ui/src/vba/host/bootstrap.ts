/**
 * The sandbox frame's document and its one script. The script waits for the page's start message
 * (from the parent window only), makes the macro Worker from the script text it carries (a
 * `blob:` URL, the only thing the frame may load) and hands the Worker the page's port; Worker
 * failures go back over the control port. The frame has an opaque origin (`sandbox="allow-scripts"`
 * without `allow-same-origin`): it can reach neither the page's DOM nor its storage, and its own
 * policy refuses every request (`connect-src 'none'`).
 *
 * A page whose Content Security Policy limits scripts must allow this script by its hash,
 * `VBA_SANDBOX_SCRIPT_HASH`: a srcdoc frame inherits the page's policy. A test keeps the hash
 * equal to the script's.
 */

/** The start message the page posts to the frame, with the Worker's port and the control port. */
export const VBA_SANDBOX_START = 'ooxml-vba-start';

/** The bootstrap script, byte for byte as the hash covers it. */
export const VBA_SANDBOX_SCRIPT = `(() => {
	let started = false;
	addEventListener('message', (event) => {
		const data = event.data;
		const ports = event.ports;
		if (started || event.source !== parent || !data || data.type !== '${VBA_SANDBOX_START}') return;
		if (typeof data.source !== 'string' || ports.length !== 2) return;
		started = true;
		const control = ports[1];
		const fail = (message) => control.postMessage({ type: 'error', message: String(message || 'The macro Worker failed.') });
		try {
			const url = URL.createObjectURL(new Blob([data.source], { type: 'text/javascript' }));
			const worker = new Worker(url, { name: 'ooxml-vba-port' });
			worker.addEventListener('error', (error) => {
				error.preventDefault();
				fail(error.message);
			});
			worker.addEventListener('messageerror', () => fail('The macro Worker received a message it could not read.'));
			worker.postMessage({ type: 'ooxml-vba-port' }, [ports[0]]);
		} catch (error) {
			fail(error && error.message);
		}
	});
})();`;

/** `'sha256-...'` of `VBA_SANDBOX_SCRIPT`, for a page's `script-src`. */
export const VBA_SANDBOX_SCRIPT_HASH = "'sha256-4NE2Xp5AFlVfPxutGjnGdydqXIT+cUOFIRX9hp8r0Ms='";

/** The policy of the frame itself: the bootstrap script, a `blob:` Worker, nothing else. */
export const VBA_SANDBOX_POLICY = [
	"default-src 'none'",
	`script-src ${VBA_SANDBOX_SCRIPT_HASH}`,
	'worker-src blob:',
	"connect-src 'none'",
	"img-src 'none'",
	"style-src 'none'",
	"font-src 'none'",
	"media-src 'none'",
	"object-src 'none'",
	"frame-src 'none'",
	"form-action 'none'",
	"base-uri 'none'",
].join('; ');

/** The frame's `srcdoc`. */
export function vbaSandboxDocument(): string {
	return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${VBA_SANDBOX_POLICY}"></head><body><script>${VBA_SANDBOX_SCRIPT}</script></body></html>`;
}
