/**
 * `prefetchWebfonts` and `prepareWebfonts` for a product that draws without the Google Fonts
 * catalogue (Word, Excel, Visio): with downloads off they do what those do with a `null` base,
 * here and at once; with them on they load `webfont-request.ts`, and the catalogue with it, on
 * first use. Calls run in order, so an early stylesheet is always settled by the load it served.
 *
 * @module fonts/webfonts-lazy
 */
import type { PrefetchWebfontsOptions, PrepareWebfontsOptions } from './webfont-request';
import {
	prefetchLinkId,
	settlePrefetchedWebfonts,
	type WebfontReadiness,
} from './webfonts-browser';

const OFF: WebfontReadiness = { href: null, families: [], unavailable: [], timedOut: false };

let request: Promise<typeof import('./webfont-request')> | undefined;
/** The catalogue half, loaded once (a failed load is retried by the next call). */
function loadRequest(): Promise<typeof import('./webfont-request')> {
	return (request ??= import('./webfont-request').catch((error: unknown) => {
		request = undefined;
		throw error;
	}));
}

/**
 * `prefetchWebfonts` once the catalogue half has loaded. `currentBase` reads the product's setting
 * again then: a load turned off (or pointed elsewhere) meanwhile requests nothing.
 */
export function prefetchWebfontsLazily(
	options: PrefetchWebfontsOptions,
	currentBase: () => string | null,
): void {
	if (options.base === null) {
		options.document.getElementById(prefetchLinkId(options.linkId))?.remove();
		return;
	}
	void loadRequest().then(
		(m) => {
			if (currentBase() === options.base) m.prefetchWebfonts(options);
		},
		() => undefined,
	);
}

/**
 * `prepareWebfonts`, loading the catalogue half first when downloads are on; like
 * {@link prefetchWebfontsLazily} it requests nothing when `currentBase` has changed by then.
 * Never rejects.
 */
export async function prepareWebfontsLazily(
	options: PrepareWebfontsOptions,
	currentBase: () => string | null,
): Promise<WebfontReadiness> {
	if (options.base === null) {
		settlePrefetchedWebfonts(options.document, options.linkId, null);
		return OFF;
	}
	try {
		const request = await loadRequest();
		if (currentBase() !== options.base) return OFF;
		return await request.prepareWebfonts(options);
	} catch {
		return OFF;
	}
}
