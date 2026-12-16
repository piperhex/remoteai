import { VbaHostError } from './host-objects';

// Writer's column labels use all uppercase then all lowercase Latin letters.
// The first three columns after z are AA, AB and AC.
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export function address(row: number, col: number) {
	let label = '';
	for (let i = col + 1; i > 0; i = Math.floor((i - 1) / letters.length))
		label = letters[(i - 1) % letters.length]! + label;
	return label + (row + 1);
}

export function cellPosition(name: string) {
	const match = /^([A-Za-z]{1,3})([1-9][0-9]{0,4})$/.exec(name);
	if (!match) throw new VbaHostError(9);
	let column = 0;
	for (const letter of match[1]!) column = column * letters.length + letters.indexOf(letter) + 1;
	return { row: Number(match[2]) - 1, col: column - 1 };
}
