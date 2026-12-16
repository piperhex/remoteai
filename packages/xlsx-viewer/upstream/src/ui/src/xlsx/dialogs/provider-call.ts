// A host provider call (linked workbook, connection data) with a time limit and an abort signal
// the provider may honour. The dialogs never wait on a provider forever.
export const PROVIDER_TIMEOUT_MS = 60_000;

export async function callProvider<T>(
	run: (signal: AbortSignal) => Promise<T>,
	timeoutMs = PROVIDER_TIMEOUT_MS,
): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		return await Promise.race([
			run(controller.signal),
			new Promise<never>((_, reject) =>
				controller.signal.addEventListener('abort', () => reject(new Error('Timed out')), {
					once: true,
				}),
			),
		]);
	} finally {
		clearTimeout(timer);
	}
}
