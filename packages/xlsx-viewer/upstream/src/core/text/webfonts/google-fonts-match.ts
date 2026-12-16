/**
 * Which catalogue family serves each font a document uses, and the CSS2 query fragments for
 * them. Apart from `google-fonts-request.ts` (the host policy, the base URL and the href), so a
 * product that reads only the policy never loads the catalogue: it needs this module only once
 * the reader or host has turned downloads on.
 *
 * @module text/webfonts/google-fonts-match
 */
import { resolveGoogleFontsFace } from './font-weight-names';
import { findLookAlikeGoogleFontsFamily, findLookAlikeWeights } from './look-alikes';
import { findMetricCompatibleGoogleFontsFamily } from './metric-clones';
import { buildGoogleFontsFragment } from './google-fonts-request';

/** How a family the catalogue does not serve under its own name is stood in for. */
export interface WebfontServeOptions {
	/**
	 * Serve the family's measured look-alike (`look-alikes.ts`) rather than its metric clone. Only
	 * for a product that corrects the stand-in's widths itself (PowerPoint); others keep the clone,
	 * whose advances already match.
	 */
	readonly lookAlikes?: boolean | undefined;
}

/** The family the stylesheet serves for `family` (itself or its stand-in), or `null`. */
export function servedGoogleFontsFamily(
	family: string,
	options?: WebfontServeOptions,
): string | null {
	return (
		resolveGoogleFontsFace(family)?.family ??
		(options?.lookAlikes ? findLookAlikeGoogleFontsFamily(family) : null) ??
		findMetricCompatibleGoogleFontsFamily(family)
	);
}

/**
 * The query fragments for the candidate families the catalogue knows, under their canonical
 * spelling or as their stand-in ({@link servedGoogleFontsFamily}); families resolving to one served family give one
 * fragment. A weight variant named as its own family ("DM Sans Light") requests its base family
 * with that weight on the axis. Unmatched families are dropped without any request. Sorted, so
 * the href depends only on which families a document uses. `onResolved` hears every candidate
 * that matched.
 */
export function matchGoogleWebfontFragments(
	families: readonly string[],
	onResolved?: (family: string) => void,
	options?: WebfontServeOptions,
): string[] {
	const weightsByFamily = new Map<string, Set<number>>();
	// A family requested only as a look-alike asks for exactly the look-alike's weights; one the
	// document also names directly (or as a metric clone) keeps the standard 400 and 700.
	const standardFamilies = new Set<string>();
	for (const family of families) {
		const face = resolveGoogleFontsFace(family);
		const canonical = face?.family ?? servedGoogleFontsFamily(family, options);
		if (canonical === null) continue;
		onResolved?.(family);
		let weights = weightsByFamily.get(canonical);
		if (!weights) {
			weights = new Set();
			weightsByFamily.set(canonical, weights);
		}
		const lookAlike = !face && options?.lookAlikes ? findLookAlikeWeights(family) : undefined;
		if (lookAlike && findLookAlikeGoogleFontsFamily(family) === canonical) {
			weights.add(lookAlike.regular);
			weights.add(lookAlike.bold);
		} else {
			standardFamilies.add(canonical);
		}
		if (face?.weight !== undefined) {
			// The regular face, and the face bold runs in this family ask for.
			weights.add(face.weight);
			weights.add(Math.max(700, face.weight));
		}
	}
	return [...weightsByFamily]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([family, weights]) =>
			buildGoogleFontsFragment(family, weights, standardFamilies.has(family)),
		);
}
