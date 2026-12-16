/** How formulas name a cell of a section row. */
export function rowReferenceNames(
	name: string,
	sectionIndex: string,
	ix: string | undefined,
	named: string | undefined,
	cell: string,
): string[] {
	const number = String(Number(ix ?? '0'));
	if (name === 'Geometry') return [`Geometry${Number(sectionIndex) + 1}.${cell}${number}`];
	const prefix =
		name === 'Property'
			? 'Prop'
			: name === 'Connection'
				? 'Connections'
				: name === 'Control'
					? 'Controls'
					: name === 'Character'
						? 'Char'
						: name === 'Paragraph'
							? 'Para'
							: name;
	if (['User', 'Prop'].includes(prefix) && named !== undefined)
		return cell === 'Value'
			? [`${prefix}.${named}`, `${prefix}.${named}.Value`]
			: [`${prefix}.${named}.${cell}`];
	if (['Scratch', 'Connections', 'Controls'].includes(prefix)) {
		// Rows are numbered from one in formulas; a named row is also reached by its name.
		const index = String(Number(ix ?? '0') + 1);
		return [
			...(ix !== undefined ? [`${prefix}.${cell}${index}`] : []),
			...(named !== undefined
				? cell === 'X'
					? [`${prefix}.${named}`, `${prefix}.${named}.X`]
					: [`${prefix}.${named}.${cell}`]
				: []),
		];
	}
	if (['Char', 'Para'].includes(prefix))
		return number === '0' ? [`${prefix}.${cell}`] : [`${prefix}.${cell}[${Number(number) + 1}]`];
	return [`${prefix}.${named ?? number}.${cell}`];
}
