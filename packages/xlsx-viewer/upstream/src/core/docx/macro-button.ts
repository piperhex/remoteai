/** The name token and the label of a literal MACROBUTTON instruction.
 * Keep offsets in the original instruction, including spaces and quotes.
 * No switches or display text ever become part of the command. */
export function macroButton(instruction: string) {
	const match = /^(\s*MACROBUTTON\s+)(?:"([^"\\\s]+)"|([^"\\\s]+))(?=\s|$)/iu.exec(instruction);
	if (!match) return undefined;
	const name = match[2] ?? match[3]!;
	const from = match[1]!.length + (match[2] ? 1 : 0);
	const label = instruction
		.slice(match[0].length)
		.trim()
		.replace(/\\\*\s+(?:MERGEFORMAT|CHARFORMAT)$/iu, '')
		.trimEnd();
	return {
		name,
		from,
		to: from + name.length,
		label:
			label.length >= 2 && label.startsWith('"') && label.endsWith('"')
				? label.slice(1, -1).replace(/\\(["\\])/gu, '$1')
				: label,
	};
}
