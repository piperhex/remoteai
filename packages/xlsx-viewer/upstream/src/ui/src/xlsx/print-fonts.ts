/**
 * The host's font files in the print document. Printing and Print Preview draw in their own frame,
 * whose `FontFaceSet` does not see the faces added to the editor's page, so the files the host
 * supplied (`fonts`, see `host-fonts.ts`) are written into the frame as `@font-face` rules with a
 * `data:` source, and the `FontFace` entries, whose bytes cannot be read back, are added to the
 * frame's own set (`fonts/frame-fonts`). Nothing is fetched: the bytes are already on the page.
 *
 * @module xlsx/print-fonts
 */
import { hostFontFaceCss } from '../fonts/host-font-css';
import { registerFrameFonts } from '../fonts/frame-fonts';
import { isFontFace, type HostFont } from '../fonts/host-font-keys';

/** How long printing waits for the frame's faces before it prints anyway. */
export const PRINT_FONT_WAIT_MS = 3000;

/** `@font-face` rules for `fonts` (the shared `hostFontFaceCss`, which skips `FontFace`s). */
export function printFontCss(fonts: readonly HostFont[]): string {
	return hostFontFaceCss(fonts);
}

/** `html` (a `buildPrintHtml` document) with the rules for `fonts` at the end of its head. */
export function withPrintFonts(html: string, fonts: readonly HostFont[]): string {
	const css = printFontCss(fonts);
	if (!css) return html;
	const at = html.indexOf('</head>');
	const style = `<style data-xve-host-fonts>\n${css}\n</style>`;
	return at < 0 ? `${style}${html}` : `${html.slice(0, at)}${style}${html.slice(at)}`;
}

/**
 * Adds the `FontFace` entries of `fonts` to the print document's set, then resolves once every
 * face it holds has loaded (or failed), or after {@link PRINT_FONT_WAIT_MS}; at once when there is
 * nothing to wait for. The frame takes the faces with it when it is removed.
 */
export function printFontsLoaded(doc: Document, fonts: readonly HostFont[] = []): Promise<void> {
	const set = doc.fonts as FontFaceSet | undefined;
	const shared = registerFrameFonts(doc, fonts.filter(isFontFace));
	if (!set || (!shared && !doc.querySelector('style[data-xve-host-fonts]'))) {
		return Promise.resolve();
	}
	const loads = [...set].map((face) =>
		face.load().then(
			() => undefined,
			() => undefined,
		),
	);
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, PRINT_FONT_WAIT_MS);
		void Promise.all([...loads, shared?.ready]).then(() => {
			clearTimeout(timer);
			resolve();
		});
	});
}

/** A print's document with the host's `fonts`, and the wait `printHtml` runs before printing. */
export function printWithFonts(
	html: string,
	fonts: readonly HostFont[],
): [string, (doc: Document) => Promise<void>] {
	return [withPrintFonts(html, fonts), (doc) => printFontsLoaded(doc, fonts)];
}

/**
 * Print Preview's frame with the host's `fonts`: the document with their rules (loaded into the
 * frame when there are any), and their `FontFace`s added to the frame's set after each load.
 * Returns what {@link printWithFonts} does, for the dialog's Print button.
 */
export function previewFonts(
	frame: HTMLIFrameElement,
	html: string,
	fonts: readonly HostFont[],
): [string, (doc: Document) => Promise<void>] {
	const printed = printWithFonts(html, fonts);
	const share = () => {
		if (frame.contentDocument) void printed[1](frame.contentDocument);
	};
	frame.addEventListener('load', share);
	if (printed[0] === html) share();
	else frame.srcdoc = printed[0];
	return printed;
}
