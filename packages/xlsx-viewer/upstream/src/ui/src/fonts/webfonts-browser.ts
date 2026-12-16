/**
 * The browser side of the webfont fallback every product shares: whether a family is installed,
 * the managed `<link>` for the CSS2 stylesheet, and a bounded wait for the faces a document draws.
 * Which families to request and how is `ooxml-core/text` (`text/webfonts`); a product reduces its
 * model to `WebfontRun`s and calls {@link prepareWebfonts} between parsing and showing (or
 * relaying out) a document.
 *
 * The catalogue half (which families to request, the stylesheet, the wait) is
 * `webfont-request.ts`; `webfonts.ts` exports both.
 *
 * Moved from PowerPoint's `render/google-webfonts.ts`, `google-webfonts-link.ts` and
 * `deck-webfont-readiness.ts`, which now delegate here.
 *
 * @module fonts/webfonts-browser
 */
import { selectGoogleWebfontFamilies, type WebfontFace, type WebfontRun } from 'ooxml-core/text';
import { isHostFontFamily } from './font-set-events';

/**
 * How long a loaded document may wait for its webfonts before it is shown with stand-in faces:
 * about the browser's own block period for `font-display: swap`. Cached faces arrive well inside
 * it; a first download on a slow network does not hold the document back, and a face that arrives
 * later is laid out again in place (each product listens for `document.fonts` `loadingdone`).
 * Waiting longer to avoid one reflow keeps the reader looking at a loading screen.
 */
export const WEBFONT_TIMEOUT_MS = 150;
/** How long the wait lasts before progress is reported. */
export const WEBFONT_PROGRESS_DELAY_MS = 400;

/** Text measured for the local-availability check (mixed glyph widths). */
const INSTALLED_FONT_TEST_STRING = 'mmmmmmmmmmllww';

/**
 * Best-effort "is this family available without any network fetch?". `document.fonts.check`
 * cannot answer it (Chromium reports any unmatched quoted family as loaded), so a test string is
 * measured on a canvas with `<family>, <fallback>` and with `<fallback>` alone: an installed family
 * differs for at least one fallback class. A false negative only loads a face that was not needed.
 */
export function isFontFamilyInstalledLocally(family: string): boolean {
	if (typeof document === 'undefined') return false;
	try {
		const context = document.createElement('canvas').getContext('2d');
		if (!context) return false;
		const quoted = `"${family.replace(/[\\"]/gu, '\\$&')}"`;
		for (const fallback of ['monospace', 'serif', 'sans-serif']) {
			context.font = `72px ${fallback}`;
			const base = context.measureText(INSTALLED_FONT_TEST_STRING).width;
			context.font = `72px ${quoted}, ${fallback}`;
			if (context.measureText(INSTALLED_FONT_TEST_STRING).width !== base) return true;
		}
		return false;
	} catch {
		return false;
	}
}

/** The id of the early stylesheet {@link prefetchWebfonts} adds beside a product's link. */
export const prefetchLinkId = (linkId: string) => `${linkId}-prefetch`;

/**
 * Point the managed `<link id>` at `href`, untouched when it already does; `null` removes it, and
 * with it the early stylesheet {@link prefetchWebfonts} added for the same product, so turning
 * downloads off leaves nothing behind.
 */
export function syncGoogleWebfontStylesheet(
	doc: Document,
	id: string,
	href: string | null,
): HTMLLinkElement | null {
	const existing = doc.getElementById(id) as HTMLLinkElement | null;
	if (!href) {
		existing?.remove();
		// A load still parsing keeps its early stylesheet (see `settlePrefetchedWebfonts`).
		const early = id.endsWith('-prefetch') ? null : doc.getElementById(prefetchLinkId(id));
		if (early && !(early as HTMLElement).dataset['pending']) early.remove();
		return null;
	}
	// Even assigning the same href can make the browser reload a stylesheet.
	if (existing?.getAttribute('href') === href) return existing;
	const link = existing ?? doc.createElement('link');
	link.id = id;
	link.rel = 'stylesheet';
	link.href = href;
	if (!existing) doc.head.appendChild(link);
	return link;
}

/**
 * Families already resolved this session, by referenced spelling. Once a webfont has loaded it
 * satisfies the canvas check, so re-checking would drop it from the href, remove the very
 * `<link>` that made it available and find it missing again: an oscillation.
 */
const resolvedFamilies = new Set<string>();

/** Records a family the catalogue served, so the canvas check never drops it again. */
export function markWebfontResolved(family: string): void {
	resolvedFamilies.add(family);
}

/** Reset the session cache (test isolation). */
export function resetWebfontSessionCache(): void {
	resolvedFamilies.clear();
}

/** Stable fingerprint of a document's webfont runs and base URL, for detecting font edits. */
export function webfontRunsKey(base: string, runs: readonly WebfontRun[]): string {
	const seen = new Set<string>();
	for (const run of runs) seen.add(`${run.family}:${run.bold ? 1 : 0}:${run.italic ? 1 : 0}`);
	return `${base}\0${[...seen].sort().join('|')}`;
}

/**
 * The families to look up: neither embedded nor installed (and not already resolved), nor named
 * by a host's `fonts` option, which counts from the moment it is set, loaded or not
 * (`font-set-events.ts`).
 */
export function selectWebfontCandidates(
	families: Iterable<string>,
	embedded: Iterable<string> = [],
	isLocallyInstalled: (family: string) => boolean = isFontFamilyInstalledLocally,
): string[] {
	return selectGoogleWebfontFamilies(
		families,
		embedded,
		(family) =>
			isHostFontFamily(family) || (!resolvedFamilies.has(family) && isLocallyInstalled(family)),
	);
}

/**
 * Called once a load has parsed (both {@link prepareWebfonts} and PowerPoint's
 * `prepareDeckWebfonts` do): the early stylesheet stops being pending, so a later
 * `syncGoogleWebfontStylesheet(id, null)` removes it, and with downloads off it goes at once.
 */
export function settlePrefetchedWebfonts(doc: Document, linkId: string, base: string | null): void {
	const early = doc.getElementById(prefetchLinkId(linkId)) as HTMLElement | null;
	if (!early) return;
	if (base === null) early.remove();
	else delete early.dataset['pending'];
}

/** Progress of the wait, by webfont family (the names the stylesheet serves). */
export interface WebfontProgress {
	loaded: number;
	total: number;
	families: readonly string[];
}

export interface WebfontReadiness {
	/** The stylesheet the managed `<link>` now points at, or `null`. */
	href: string | null;
	/** Webfont families waited for (canonical catalogue names). */
	families: readonly string[];
	/** Referenced families with no installed, embedded or catalogue face. */
	unavailable: readonly string[];
	/** The wait ended at the timeout with faces still downloading. */
	timedOut: boolean;
}

/** Resolves once `link`'s stylesheet has loaded or failed. */
function stylesheetSettled(link: HTMLLinkElement): Promise<void> {
	if (link.sheet) return Promise.resolve();
	return new Promise((resolve) => {
		link.addEventListener('load', () => resolve(), { once: true });
		link.addEventListener('error', () => resolve(), { once: true });
	});
}

async function loadFace(fonts: FontFaceSet, face: WebfontFace): Promise<void> {
	try {
		await fonts.load(face.font, face.chars.size > 0 ? [...face.chars].join('') : 'x');
	} catch {
		// A face that fails is drawn by the stand-in, as without the wait.
	}
}

/**
 * The bounded wait shared with PowerPoint's deck loader.
 *
 * Without `followMs`, a face still downloading when the wait ends reports nothing more (the
 * document is shown and swaps the face in silently). With it, the download keeps being reported
 * after the wait returns, from `progressDelayMs` until every face has loaded or failed, the
 * stylesheet failed, or `followMs` passed; `onProgressEnd` then runs once, when anything was
 * reported, so a host can show the download (a status bar item) and clear it again.
 */
export async function waitForFaces(
	link: HTMLLinkElement,
	fontSet: FontFaceSet,
	faces: ReadonlyMap<string, readonly WebfontFace[]>,
	families: readonly string[],
	context: {
		href: string | null;
		unavailable: readonly string[];
		timeoutMs: number;
		progressDelayMs: number;
		onProgress?: (progress: WebfontProgress) => void;
		followMs?: number;
		onProgressEnd?: () => void;
	},
): Promise<WebfontReadiness> {
	const { href, unavailable, timeoutMs, progressDelayMs, onProgress, followMs, onProgressEnd } =
		context;
	let loaded = 0;
	let reporting = false;
	let over = false;
	const timers: ReturnType<typeof setTimeout>[] = [];
	const report = (): void => {
		if (reporting && !over) onProgress?.({ loaded, total: families.length, families });
	};
	// Ends the reporting for good: when the download settles, at `followMs`, or when the wait
	// returns without `followMs`.
	const end = (): void => {
		if (over) return;
		over = true;
		for (const timer of timers) clearTimeout(timer);
		if (reporting) {
			reporting = false;
			onProgressEnd?.();
		}
	};
	const download = (async () => {
		await stylesheetSettled(link);
		await Promise.all(
			[...faces.values()].map(async (familyFaces) => {
				await Promise.all(familyFaces.map((face) => loadFace(fontSet, face)));
				loaded += 1;
				report();
			}),
		);
	})();
	timers.push(
		setTimeout(() => {
			reporting = true;
			report();
		}, progressDelayMs),
	);
	if (followMs !== undefined) {
		timers.push(setTimeout(end, followMs));
		void download.then(end);
	}
	let waitTimer: ReturnType<typeof setTimeout> | undefined;
	const timedOut = await Promise.race([
		download.then(() => false),
		new Promise<boolean>((resolve) => {
			waitTimer = setTimeout(() => resolve(true), timeoutMs);
		}),
	]);
	clearTimeout(waitTimer);
	// Without `followMs` a face still downloading must not report into a document already shown.
	if (followMs === undefined || !timedOut) end();
	return { href, families, unavailable, timedOut };
}
