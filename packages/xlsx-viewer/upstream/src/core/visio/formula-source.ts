/** Transform formula syntax while preserving double-quoted string literals exactly. */
export function mapVisioFormulaSyntax(
	source: string,
	transform: (segment: string) => string,
): string {
	return source
		.split(/("(?:[^"]|"")*")/g)
		.map((part, index) => (index % 2 ? part : transform(part)))
		.join('');
}
/** Mask strings before scanning executable function/reference syntax. */
export const unquotedVisioFormula = (source: string) =>
	source
		.split(/("(?:[^"]|"")*")/g)
		.map((part, index) => (index % 2 ? ' ' : part))
		.join('');

/** Remap references within a copied selection without changing literal text. */
export function remapSheetIds(source: string, mapping: ReadonlyMap<string, string>): string {
	return mapVisioFormulaSyntax(source, (segment) =>
		segment.replace(/\bSheet\.(\d+)(?=\s*!)/gi, (match, id: string) => {
			const next = mapping.get(String(Number(id)));
			return next === undefined ? match : `Sheet.${next}`;
		}),
	);
}
