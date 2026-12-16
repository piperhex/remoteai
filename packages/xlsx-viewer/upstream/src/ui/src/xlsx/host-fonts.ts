/**
 * The `fonts` option of `<xlsx-editor>`: font files the host supplies (see `fonts/host-fonts`).
 * They are added to the element's document `FontFaceSet` as soon as the option is set, `load()`
 * waits for them before a workbook is first shown, and once a change settles the grid measures
 * text again and repaints (through the shared coalesced remeasure, never a `loadingdone` event a
 * face built from bytes may not fire). The faces leave the page when the option changes and when
 * the element stays disconnected, and come back when it is connected again. Printing gets the
 * byte entries as `@font-face` rules of the print document (`print.ts`), which has its own set,
 * and the `FontFace` entries added to that set (`print-fonts.ts`).
 * The shared registration code loads on first use, so a workbook without host fonts never
 * downloads it; the families are named for the webfont lookup at once
 * (`fonts/font-set-events`), so none is requested from Google Fonts while that code loads.
 *
 * @module xlsx/host-fonts
 */
import type { HostFont, HostFonts, HostFontsOption, HostFontsResult } from '../fonts/host-fonts';
import { nameHostFonts } from '../fonts/font-set-events';

const NOTHING: HostFontsResult = { changed: false, families: [], failed: [] };

export interface XlsxHostFontsHost {
	readonly host: HTMLElement;
	/** Measures text again and repaints, coalesced (the webfont fallback's `schedule`). */
	relayout(): void;
}

/** Each element's host fonts, so a dialog that only holds the element can reach them. */
const byHost = new WeakMap<HTMLElement, XlsxHostFonts>();

/** The entries the print paths of `host` use (none without host fonts). */
export async function hostPrintFontsOf(host: HTMLElement): Promise<HostFont[]> {
	return (await byHost.get(host)?.printFonts()) ?? [];
}

export class XlsxHostFonts {
	readonly #owner: XlsxHostFontsHost;
	#fonts: HostFonts | undefined;
	#loading: Promise<HostFonts> | undefined;
	#ready: Promise<HostFontsResult> = Promise.resolve(NOTHING);
	#option: HostFontsOption = undefined;
	/** The faces were removed because the element left the page. */
	#parked = false;

	constructor(owner: XlsxHostFontsHost) {
		this.#owner = owner;
		byHost.set(owner.host, this);
	}

	/** The host's value, as given. */
	get option(): HostFontsOption {
		return this.#option;
	}

	/** Registers `value` (unless the element is away) and lays text out again once it settles. */
	set option(value: HostFontsOption) {
		this.#option = value ?? undefined;
		if (!this.#parked) this.#register(this.#option);
	}

	/** The latest registration, settled (what `load()` waits for). Never rejects. */
	get ready(): Promise<HostFontsResult> {
		return this.#ready;
	}

	/** Families registered and loaded. */
	get families(): readonly string[] {
		return this.#fonts?.families ?? [];
	}

	/**
	 * The entries a print document can use: the byte and local URL entries as files (written as
	 * `data:` rules), then the `FontFace` entries (added to its set), see `print-fonts.ts`.
	 */
	async printFonts(): Promise<HostFont[]> {
		return this.#parked || !this.#fonts ? [] : this.#fonts.printFonts();
	}

	/** The element left the page for good: remove the faces until it is connected again. */
	park(): void {
		if (this.#parked) return;
		this.#parked = true;
		if (this.#loading) this.#register(null);
	}

	/** The element is connected (again): register the option it holds. */
	resume(): void {
		if (!this.#parked) return;
		this.#parked = false;
		this.#register(this.#option);
	}

	/** The shared registration, loaded the first time there is something to register. */
	#load(): Promise<HostFonts> {
		this.#loading ??= import('../fonts/host-fonts').then(({ createHostFonts }) => {
			this.#fonts = createHostFonts(() => this.#owner.host.ownerDocument?.fonts);
			return this.#fonts;
		});
		return this.#loading;
	}

	#register(value: HostFontsOption): void {
		// Named at once, so the webfont lookup skips them while the code and the files still load.
		nameHostFonts(this, value);
		if (!this.#loading && !value?.length) return;
		// Calls settle in order once the code has loaded, so the latest value wins.
		this.#ready = this.#load()
			.then((fonts) => fonts.set(value))
			.then(
				(result) => {
					if (result.changed) this.#owner.relayout();
					return result;
				},
				() => NOTHING,
			);
	}
}
