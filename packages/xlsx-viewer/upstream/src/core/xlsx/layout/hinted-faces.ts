// Reads the measured advances of `hinted-advances.generated.ts` (#752). This module and the table
// form the chunk `loadHintedAdvances` (`hinted-advances.ts`) loads on demand.
import {
	ACCENT_BASES,
	ACCENTED,
	HINTED_ADVANCES,
	PRINT_EMS,
	SCREEN_EMS,
} from './hinted-advances.generated';

/** Where the text is laid out: Excel's 96 dpi screen or its 600 dpi printer (PDF export). */
export type Device = 'screen' | 'print';

/** A face's whole-pixel advances at one pixel em. */
export interface HintedFace {
	/** The advance of the character with UTF-16 code `code`, if measured. */
	advance(code: number): number | undefined;
	/** The pixels Excel adds to italic text in this face, if measured at this em. */
	readonly slant: number | undefined;
}

const FIRST = 32;
const LAST = 126;
const faces = new Map<string, HintedFace | null>();
let accents: Map<number, number> | undefined;

/** The characters one pixel narrower and wider at the `position`th em of an encoded string. */
function changesAt(encoded: string, position: number): readonly [string, string] {
	let index = 0;
	const part = () => {
		let count = encoded.charCodeAt(index++) - 48;
		if (count === 126 - 48) count = 78 + encoded.charCodeAt(index++) - 48;
		index += count;
		return encoded.slice(index - count, index);
	};
	for (let at = 0; index < encoded.length; at++) {
		const narrower = part();
		const wider = part();
		if (at === position) return [narrower, wider];
	}
	return ['', ''];
}

/**
 * The measured advances of `family` (any case) in the face of `bold` and `italic` at pixel em
 * `em` on `device`, or undefined when the table does not have the face. At an em that was not
 * measured the advances are the design advances rounded to whole pixels.
 */
export function hintedFace(
	family: string,
	bold: boolean,
	italic: boolean,
	em: number,
	device: Device,
): HintedFace | undefined {
	if (!(em > 0)) return undefined;
	const name = family.trim().toLowerCase();
	const face = `${bold ? 'bold' : ''}${italic ? 'italic' : ''}` || 'regular';
	const key = `${name}|${face}|${em}|${device}`;
	const cached = faces.get(key);
	if (cached !== undefined) return cached ?? undefined;
	const entry = Object.hasOwn(HINTED_ADVANCES, name) ? HINTED_ADVANCES[name]?.[face] : undefined;
	let result: HintedFace | null = null;
	if (entry?.units) {
		const [first, last] = SCREEN_EMS;
		const position =
			device === 'screen' ? (em >= first && em <= last ? em - first : -1) : PRINT_EMS.indexOf(em);
		const advances = entry.units.split(' ').map((units) => Math.round((Number(units) * em) / 2048));
		const [narrower, wider] = position < 0 ? ['', ''] : changesAt(entry[device] ?? '', position);
		for (const character of narrower) advances[character.charCodeAt(0) - FIRST]! -= 1;
		for (const character of wider) advances[character.charCodeAt(0) - FIRST]! += 1;
		const slantAt =
			position < 0 ? -1 : device === 'screen' ? position : last - first + 1 + position;
		const slant = italic ? entry.slant?.charCodeAt(slantAt) : 48;
		if (!accents) {
			accents = new Map();
			for (let index = 0; index < ACCENTED.length; index++)
				accents.set(ACCENTED.charCodeAt(index), ACCENT_BASES.charCodeAt(index));
		}
		const bases = accents;
		result = {
			// `charCodeAt` gives NaN past the end, and so does a face measured without its ascent.
			slant: slant! >= 48 ? slant! - 48 : undefined,
			advance: (code) => {
				const base = code >= FIRST && code <= LAST ? code : bases.get(code);
				return base === undefined ? undefined : advances[base - FIRST];
			},
		};
	}
	faces.set(key, result);
	return result ?? undefined;
}
