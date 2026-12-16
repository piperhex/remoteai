/**
 * SVG path data (`d`) split into commands and their numbers, shared by the
 * path flattener and the path-to-segments reader.
 *
 * Numbers may run together (`10-5.5.5` is 10, -5.5, .5), and an arc's two
 * flags may be written without separators (`a1 1 0 011 1`), as the SVG path
 * grammar allows.
 *
 * @module geometry/svg-path-tokens
 */

/** One command letter and the numbers that follow it. */
export interface SvgPathToken {
	type: string;
	values: number[];
}

const NUMBER_RE = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/uy;
const UNICODE_SPACE = /\s/u;

function isCommandCode(code: number): boolean {
	// Uppercase/lowercase M L H V C S Q T A Z
	const upper = code >= 97 ? code - 32 : code;
	return (
		upper === 77 || // M
		upper === 76 || // L
		upper === 72 || // H
		upper === 86 || // V
		upper === 67 || // C
		upper === 83 || // S
		upper === 81 || // Q
		upper === 84 || // T
		upper === 65 || // A
		upper === 90 // Z
	);
}

/**
 * Split `d` into commands. A lenient read (the default) skips what is not a
 * command or a number; a strict read throws a `SyntaxError` for it and for
 * numbers before the first command.
 */
export function tokenizeSvgPath(d: string, options?: { strict?: boolean }): SvgPathToken[] {
	const strict = options?.strict === true;
	const tokens: SvgPathToken[] = [];
	let current: SvgPathToken | undefined;
	let isArc = false;
	const len = d.length;
	let i = 0;
	while (i < len) {
		const code = d.charCodeAt(i);
		// Comma (44) or ASCII whitespace (space 32, tab 9, LF 10, VT 11, FF 12, CR 13)
		if (code === 44 || code === 32 || (code >= 9 && code <= 13)) {
			i += 1;
			continue;
		}
		if (code > 127 && UNICODE_SPACE.test(d.charAt(i))) {
			i += 1;
			continue;
		}
		if (((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) && isCommandCode(code)) {
			const ch = d.charAt(i);
			current = { type: ch, values: [] };
			isArc = code === 65 || code === 97;
			tokens.push(current);
			i += 1;
			continue;
		}
		if (isArc && current) {
			const position = current.values.length % 7;
			if ((position === 3 || position === 4) && (code === 48 || code === 49)) {
				current.values.push(code - 48);
				i += 1;
				continue;
			}
		}
		NUMBER_RE.lastIndex = i;
		const match = NUMBER_RE.exec(d);
		if (!match || !current) {
			if (strict) {
				throw new SyntaxError(
					current
						? `Unexpected "${d.charAt(i)}" in SVG path at ${i}`
						: 'SVG path data must start with a command',
				);
			}
			i += match ? match[0].length : 1;
			continue;
		}
		current.values.push(Number.parseFloat(match[0]));
		i += match[0].length;
	}
	return tokens;
}
