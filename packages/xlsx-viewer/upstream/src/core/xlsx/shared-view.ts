import { sharedWeakMap } from '../opc/shared-state';
import type { Workbook } from './model';

// The grid, collaboration and headless editor can be loaded through different
// entry points. A per-workbook lease covers the lifetime of each live binding.
const bindings = sharedWeakMap<Workbook, number>('xlsx.sharedViews.v1');

export function sharingWorkbook(book: Workbook): boolean {
	return bindings.has(book);
}

export function requireDefaultView(book: Workbook): void {
	if (book.sheets.some((sheet) => sheet.activeNamedView))
		throw new Error('Return to Default before applying shared workbook changes.');
}

export function bindSharedView(book: Workbook): () => void {
	requireDefaultView(book);
	bindings.set(book, (bindings.get(book) ?? 0) + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const count = bindings.get(book) ?? 0;
		if (count <= 1) bindings.delete(book);
		else bindings.set(book, count - 1);
	};
}
