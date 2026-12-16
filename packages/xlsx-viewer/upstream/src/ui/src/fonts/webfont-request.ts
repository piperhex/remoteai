/**
 * The catalogue half of the shared webfont fallback (`webfonts.ts` is the browser half): which
 * families the Google Fonts catalogue serves for a document, the stylesheet that requests them,
 * the early stylesheet a file's declared fonts start before it is parsed, and the bounded wait.
 * Kept apart because it loads the catalogue: Word, Excel and Visio import it (through
 * `webfonts-lazy.ts`) only when the reader or host has turned downloads on.
 *
 * @module fonts/webfont-request
 */
import { readDeclaredFonts } from 'ooxml-core/opc';
import {
	buildGoogleFontsHref,
	collectRunFamilies,
	collectWebfontFaces,
	matchGoogleWebfontFragments,
	type WebfontRun,
	type WebfontServeOptions,
} from 'ooxml-core/text';
import {
	WEBFONT_PROGRESS_DELAY_MS,
	WEBFONT_TIMEOUT_MS,
	isFontFamilyInstalledLocally,
	markWebfontResolved,
	prefetchLinkId,
	selectWebfontCandidates,
	settlePrefetchedWebfonts,
	syncGoogleWebfontStylesheet,
	waitForFaces,
	type WebfontProgress,
	type WebfontReadiness,
} from './webfonts-browser';

/** The CSS2 fragments for the candidates, recording each match in the session cache. */
export function matchWebfontFragments(
	candidates: readonly string[],
	options?: WebfontServeOptions,
): string[] {
	return matchGoogleWebfontFragments(candidates, markWebfontResolved, options);
}

/** The stylesheet href for the candidates, or `null` (also when `base` is `null`: off). */
export function webfontHref(
	candidates: readonly string[],
	base: string | null,
	options?: WebfontServeOptions,
): string | null {
	if (base === null) return null;
	return buildGoogleFontsHref(matchWebfontFragments(candidates, options), base);
}

export interface PrefetchWebfontsOptions {
	document: Document;
	/** The product's managed `<link>` id; the early stylesheet takes `<id>-prefetch`. */
	linkId: string;
	/** The file as it arrived, before parsing. */
	bytes: Uint8Array | ArrayBuffer;
	/** From `resolveGoogleFontsCss2Base`; `null` (off) removes any early stylesheet. */
	base: string | null;
	isLocallyInstalled?: (family: string) => boolean;
	/** Request measured look-alikes rather than metric clones (see `WebfontServeOptions`). */
	lookAlikes?: boolean;
}

/**
 * Start downloading a file's webfonts before it is parsed. The families its package declares
 * (themes, styles, font table; `ooxml-core/opc` `readDeclaredFonts`) that are neither embedded nor
 * installed, and that the catalogue serves, go into an early stylesheet under its own link id, so
 * the browser fetches the CSS while the parse runs and the faces are usually ready by the time
 * {@link prepareWebfonts} waits for them. The exact stylesheet the product builds afterwards from
 * the runs it draws is a separate link, so neither replaces the other's `@font-face` rules
 * mid-load. Font files are only downloaded for faces the page actually uses. Returns the early
 * href, or `null`. Never throws.
 */
export function prefetchWebfonts(options: PrefetchWebfontsOptions): string | null {
	const { document: doc, linkId, bytes, base } = options;
	const id = prefetchLinkId(linkId);
	try {
		if (base === null) {
			doc.getElementById(id)?.remove();
			return null;
		}
		const declared = readDeclaredFonts(bytes);
		const candidates = selectWebfontCandidates(
			declared.families,
			declared.embedded,
			options.isLocallyInstalled ?? isFontFamilyInstalledLocally,
		);
		const href = webfontHref(candidates, base, { lookAlikes: options.lookAlikes });
		const link = syncGoogleWebfontStylesheet(doc, id, href);
		if (link) link.dataset['pending'] = '1';
		return href;
	} catch {
		return null;
	}
}

export interface PrepareWebfontsOptions {
	document: Document;
	/** The product's managed `<link>` id. */
	linkId: string;
	/** The document's text, reduced to runs. */
	runs: readonly WebfontRun[];
	/** Families the document embeds with usable files. */
	embedded?: Iterable<string>;
	/** From `resolveGoogleFontsCss2Base`; `null` turns the fallback and the wait off. */
	base: string | null;
	onProgress?: (progress: WebfontProgress) => void;
	timeoutMs?: number;
	progressDelayMs?: number;
	isLocallyInstalled?: (family: string) => boolean;
}

/**
 * Inject the stylesheet for the runs' missing families and wait (bounded) for the faces they
 * draw. Never rejects: the wait ends when every face loaded or failed, the stylesheet failed
 * (offline, blocked by policy) or `timeoutMs` passed. Progress is reported only after
 * `progressDelayMs`, so a fast or cached load shows nothing.
 */
export async function prepareWebfonts(options: PrepareWebfontsOptions): Promise<WebfontReadiness> {
	const {
		document: doc,
		linkId,
		runs,
		embedded,
		base,
		onProgress,
		timeoutMs = WEBFONT_TIMEOUT_MS,
		progressDelayMs = WEBFONT_PROGRESS_DELAY_MS,
		isLocallyInstalled = isFontFamilyInstalledLocally,
	} = options;
	settlePrefetchedWebfonts(doc, linkId, base);
	if (base === null) return { href: null, families: [], unavailable: [], timedOut: false };
	const candidates = selectWebfontCandidates(
		collectRunFamilies(runs),
		embedded,
		isLocallyInstalled,
	);
	const { faces, unavailable } = collectWebfontFaces(runs, candidates);
	const href = webfontHref(candidates, base);
	const families = [...faces.keys()];
	const link = syncGoogleWebfontStylesheet(doc, linkId, href);
	const fontSet = doc.fonts as FontFaceSet | undefined;
	if (!link || families.length === 0 || !fontSet || typeof fontSet.load !== 'function') {
		return { href, families, unavailable, timedOut: false };
	}
	return waitForFaces(link, fontSet, faces, families, {
		href,
		unavailable,
		timeoutMs,
		progressDelayMs,
		...(onProgress ? { onProgress } : {}),
	});
}
