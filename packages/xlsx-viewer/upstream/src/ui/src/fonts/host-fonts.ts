/**
 * host-fonts.ts: font files a host application supplies to an editor, the `fonts` option of
 * `<docx-editor>`, `<xlsx-editor>`, `<visio-viewer>` and every PowerPoint binding.
 *
 * The products ship no fonts, so a document set in a licensed face draws in a substitute unless
 * the device has it. A host that holds the files hands them over once: each entry is the
 * `PdfFontFile` shape `exportDocxPdf` takes (`{ family, data, bold?, italic? }`), a ready
 * `FontFace`, or a URL source (`{ family, src }`, PowerPoint's original form). They are added to
 * the page's `FontFaceSet` before the product lays text out, so measurement, painting, printing
 * and the PDF export (which embeds the byte entries) all use the same faces and break lines the
 * same way.
 *
 * {@link createHostFonts} owns its registrations: a face it added is removed when the option
 * changes or the editor is disposed, a `FontFace` the host had already added stays, and an entry
 * repeated by value (the same family, style and bytes, as a framework re-render passes) is
 * registered once. The promise of {@link HostFonts.set} settles when every face has loaded or
 * failed and says whether anything changed; the set then also receives
 * {@link FONT_SET_CHANGE_EVENT}, so a product measures again on that signal instead of waiting for
 * a `loadingdone` event that a face built from bytes never fires.
 *
 * Nothing is persisted and nothing is fetched except a URL source the host itself names.
 *
 * @module fonts/host-fonts
 */
import type { PdfFontFile } from 'ooxml-core/pdf/write';
import { announceFontSetChange, nameHostFonts } from './font-set-events';
export {
	isFontFace,
	isFontSourceUrl,
	isHostFontBytes,
	sameHostFonts,
	type FontUrlSource,
	type HostFont,
	type HostFontsOption,
} from './host-font-keys';
import {
	isFontFace,
	isHostFontBytes,
	keyOf,
	weightOf,
	type FontUrlSource,
	type HostFont,
	type HostFontsOption,
} from './host-font-keys';

export {
	announceFontSetChange,
	FONT_SET_CHANGE_EVENT,
	HOST_FONTS_WAIT_MS,
	hostFontsSettled,
	loadFontFace,
	onFontSetChange,
} from './font-set-events';

/** What a settled {@link HostFonts.set} reports. */
export interface HostFontsResult {
	/**
	 * Whether the registered faces differ from those the product last laid text out with, so it
	 * must measure again. Only the latest call reports a change; one overtaken by a later call
	 * reports `false` and leaves it to that call.
	 */
	changed: boolean;
	/** Families registered and loaded, in option order, without duplicates. */
	families: string[];
	/** Families of entries that could not be loaded (not a font, or an unreachable URL). */
	failed: string[];
}

/** One editor's host fonts. */
export interface HostFonts {
	/**
	 * Replace the registered fonts with `fonts`: faces no longer listed are removed at once, new
	 * ones are loaded and added. Never rejects.
	 */
	set(fonts: HostFontsOption): Promise<HostFontsResult>;
	/** The latest {@link set}, settled; resolves at once when nothing was ever set. */
	readonly ready: Promise<HostFontsResult>;
	/** Families registered and loaded. */
	readonly families: readonly string[];
	/**
	 * The current entries as files a PDF can embed: every byte entry, and URL entries whose source
	 * is local (`data:` or `blob:`; nothing is downloaded). `FontFace` entries hold no bytes the
	 * page can read, so they are not included.
	 */
	pdfFonts(): Promise<PdfFontFile[]>;
	/**
	 * What a print frame can use: the files {@link pdfFonts} gives, then the `FontFace` entries as
	 * the host's own objects, which a frame adds to its set (`frame-fonts.ts`).
	 */
	printFonts(): Promise<HostFont[]>;
	/** Remove every face this object added. Idempotent; a later {@link set} registers nothing. */
	dispose(): void;
}

const FORMATS = new Set(['truetype', 'opentype', 'woff', 'woff2']);

/** The bytes as a `BufferSource` `FontFace` accepts (a view of a shared buffer is copied). */
function bufferOf(data: Uint8Array): Uint8Array<ArrayBuffer> {
	return data.buffer instanceof ArrayBuffer
		? (data as Uint8Array<ArrayBuffer>)
		: new Uint8Array(data);
}

interface Entry {
	family: string;
	source: HostFont;
	/** The face while loading or loaded; `null` once it failed or could not be built. */
	face: FontFace | null;
	/** Whether this object added the face to the set (and so removes it). */
	owned: boolean;
	loading: Promise<void>;
}

/** Build (not yet load) the face for a byte or URL entry; `null` when `FontFace` refuses it. */
function buildFace(font: PdfFontFile | FontUrlSource): FontFace | null {
	if (typeof FontFace === 'undefined') return null;
	const family = font.family.trim();
	try {
		if (isHostFontBytes(font as HostFont)) {
			const file = font as PdfFontFile;
			return new FontFace(family, bufferOf(file.data), {
				weight: file.bold ? '700' : '400',
				style: file.italic ? 'italic' : 'normal',
			});
		}
		const url = font as FontUrlSource;
		const format = url.format && FORMATS.has(url.format) ? ` format("${url.format}")` : '';
		return new FontFace(family, `url("${url.src.trim()}")${format}`, {
			weight: weightOf(url),
			style: url.style === 'italic' ? 'italic' : 'normal',
		});
	} catch {
		return null;
	}
}

const settled = (result: HostFontsResult) => Promise.resolve(result);

/** Options of {@link createHostFonts}. */
export interface HostFontsOptions {
	/**
	 * Whether this is an editor's own registration (default true): it dispatches
	 * {@link FONT_SET_CHANGE_EVENT} on the set after a change, and names its families for the
	 * webfont lookup from the moment {@link HostFonts.set} is called (`font-set-events.ts`), so no
	 * product requests a family the host supplies from Google Fonts while its file loads. A caller
	 * that registers faces only as part of loading a document, and lays that document out itself
	 * afterwards, turns it off so the document being replaced is not laid out again for nothing,
	 * as does a copy registered in a print frame or a worker.
	 */
	announce?: boolean;
}

/**
 * One editor's host fonts, added to `target` (default: the ambient `document.fonts`; pass the
 * element's `ownerDocument.fonts` getter so an editor in another frame uses its own set).
 */
export function createHostFonts(
	target?: FontFaceSet | (() => FontFaceSet | null | undefined),
	options: HostFontsOptions = {},
): HostFonts {
	const announces = options.announce !== false;
	const fontSet = (): FontFaceSet | undefined =>
		(typeof target === 'function' ? target() : target) ??
		(typeof document === 'undefined' ? undefined : document.fonts) ??
		undefined;
	let entries = new Map<string, Entry>();
	let generation = 0;
	let pendingChange = false;
	let disposed = false;
	let families: string[] = [];
	let ready: Promise<HostFontsResult> = settled({ changed: false, families: [], failed: [] });

	const remove = (entry: Entry) => {
		if (entry.owned && entry.face) fontSet()?.delete(entry.face);
		entry.face = null;
		entry.owned = false;
	};

	const start = (source: HostFont): Entry => {
		const set = fontSet();
		const entry: Entry = {
			family: source.family.trim(),
			source,
			face: null,
			owned: false,
			loading: Promise.resolve(),
		};
		if (!set) return entry;
		if (isFontFace(source)) {
			try {
				entry.owned = !set.has(source);
				// A set may refuse a face made in another document (a print frame's set).
				if (entry.owned) set.add(source);
			} catch {
				entry.owned = false;
				return entry;
			}
			entry.face = source;
			entry.loading = source.load().then(
				() => undefined,
				() => remove(entry),
			);
			return entry;
		}
		const face = buildFace(source);
		if (!face) return entry;
		entry.face = face;
		entry.loading = face.load().then(
			() => {
				// Removed or replaced while loading: never add it.
				if (entry.face !== face || disposed) return;
				try {
					fontSet()?.add(face);
					entry.owned = true;
				} catch {
					entry.face = null;
				}
			},
			() => {
				entry.face = null;
			},
		);
		return entry;
	};

	return {
		get ready() {
			return ready;
		},
		get families() {
			return families;
		},
		set(fonts) {
			if (disposed) return settled({ changed: false, families: [], failed: [] });
			const mine = ++generation;
			// Named under the set getter, which is this registration's own (`font-set-events.ts`).
			if (announces) nameHostFonts(fontSet, fonts);
			const next = new Map<string, Entry>();
			for (const font of fonts ?? []) {
				if (!font) continue;
				const key = keyOf(font);
				if (key === null || next.has(key)) continue;
				next.set(key, entries.get(key) ?? start(font));
			}
			let changed = next.size !== entries.size;
			for (const [key, entry] of entries) {
				if (next.get(key) === entry) continue;
				changed = true;
				remove(entry);
			}
			entries = next;
			if (changed) pendingChange = true;
			const list = [...next.values()];
			ready = Promise.all(list.map((entry) => entry.loading)).then(() => {
				const loaded = list.filter((entry) => entry.face !== null);
				const result: HostFontsResult = {
					changed: false,
					families: [...new Set(loaded.map((entry) => entry.family))],
					failed: list.filter((entry) => entry.face === null).map((entry) => entry.family),
				};
				if (mine !== generation || disposed) return result;
				families = result.families;
				result.changed = pendingChange;
				pendingChange = false;
				if (result.changed && announces) announceFontSetChange(fontSet());
				return result;
			});
			return ready;
		},
		async pdfFonts() {
			const files: PdfFontFile[] = [];
			for (const entry of entries.values()) {
				const font = entry.source;
				if (isFontFace(font)) continue;
				if (isHostFontBytes(font)) {
					files.push(font);
					continue;
				}
				const src = (font as FontUrlSource).src.trim();
				if (!/^(?:data:|blob:)/iu.test(src)) continue;
				// Loaded on first use: only a local URL entry needs it.
				const { readLocalFontBytes } = await import('../export/pdf-font-faces');
				const data = await readLocalFontBytes(src);
				if (!data) continue;
				const weight = Number.parseInt(weightOf(font as FontUrlSource), 10);
				files.push({
					family: entry.family,
					bold: weight >= 600,
					italic: (font as FontUrlSource).style === 'italic',
					data,
				});
			}
			return files;
		},
		async printFonts() {
			const faces = [...entries.values()].map((entry) => entry.source).filter(isFontFace);
			return [...(await this.pdfFonts()), ...faces];
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			generation++;
			if (announces) nameHostFonts(fontSet, null);
			const owned = [...entries.values()].some((entry) => entry.owned);
			for (const entry of entries.values()) remove(entry);
			if (owned && announces) announceFontSetChange(fontSet());
			entries.clear();
			families = [];
		},
	};
}

/**
 * The PDF fonts for an export: the host's files first (so a host face wins over the page's own),
 * then `extra`, without a second file for the same family and style.
 */
export function mergePdfFonts(
	host: readonly PdfFontFile[],
	extra: readonly PdfFontFile[],
): PdfFontFile[] {
	const seen = new Set<string>();
	const out: PdfFontFile[] = [];
	for (const file of [...host, ...extra]) {
		const key = `${file.family.toLowerCase()}|${file.bold ? 1 : 0}|${file.italic ? 1 : 0}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(file);
	}
	return out;
}
