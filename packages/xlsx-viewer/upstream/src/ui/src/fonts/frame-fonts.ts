/**
 * The host's `fonts` in another document of the page: a print frame, whose `FontFaceSet` does not
 * see the faces the editor registered. The entries are added to the frame's own set, and a
 * `FontFace` entry goes in as the host's object itself: its bytes cannot be read back, so it
 * cannot be written into the frame as an `@font-face` rule, but a set accepts a face made in
 * another document of the page. Chromium, Firefox and WebKit all do, and the frame lays its text
 * out (and so prints it) with the face: `e2e/xlsx/host-fonts-print.spec.ts` in Chromium, and
 * Playwright's Firefox and WebKit builds checked by hand. A set that refused one would only leave
 * that family on its fallback font, the same as a URL that cannot be reached: the helper reports
 * it as failed and never throws. Visio's print frame registers every entry here; Excel's writes
 * byte entries as `data:` rules (`host-font-css.ts`) and adds its `FontFace` entries here.
 *
 * @module fonts/frame-fonts
 */
import { createHostFonts, hostFontsSettled, type HostFontsOption } from './host-fonts';

export interface FrameFonts {
	/**
	 * Settles once every face has loaded or failed, or after `HOST_FONTS_WAIT_MS` at most (a slow
	 * URL source delays a print no longer than it delays the page). Never rejects.
	 */
	ready: Promise<void>;
	/** Remove the faces from the frame's set. */
	dispose(): void;
}

/**
 * Register `fonts` in `frame`'s set; `undefined` when there is nothing to register or the
 * document has no `FontFaceSet`. The families are not named for the webfont lookup (the editor's
 * own registration does that), and the frame's set hears no change event.
 */
export function registerFrameFonts(
	frame: Document,
	fonts: HostFontsOption,
): FrameFonts | undefined {
	if (!fonts?.length || !frame.fonts) return undefined;
	const registered = createHostFonts(frame.fonts, { announce: false });
	void registered.set(fonts);
	return { ready: hostFontsSettled(registered), dispose: () => registered.dispose() };
}
