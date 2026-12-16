// Excel 4.0 macro and dialog sheets share string and style tables with worksheets.
// The writer rebuilds those tables, so an old cell index could resolve to different
// text or formatting even when the original sheet part itself was copied verbatim.
import { buildXml, elements, NS, type XmlElement } from '../../xml/index';
import { decodeXmlPartText } from '../../xml/decode';
import { normalizeStrictMarkup } from '../../opc/strict-markup';
import { parseDataXml } from '../read/limits';
import { parseSharedStrings, type SharedString } from '../read/shared-strings';
import { parseStyles } from '../read/styles';
import type { PackageWriter } from './package-writer';
import type { SharedStringTable } from './shared-strings';
import { hasCarriedRefEdits, patchCarriedFormula, type CarriedRefEdits } from './carried-refs';

function children(node: XmlElement, name: string) {
	return elements(node).filter(
		(child) =>
			child.localName === name && (child.namespaceURI === NS.x || child.namespaceURI === NS.xm),
	);
}

function indexOf(value: string, label: string): number {
	const index = Number(value);
	if (!value.trim() || !Number.isSafeInteger(index) || index < 0)
		throw new Error(`Cannot preserve an invalid ${label} index on a macro or dialog sheet.`);
	return index;
}

export function remapCarriedCells(
	writer: PackageWriter,
	sheets: readonly string[],
	strings: SharedStringTable,
	stylesPart: string | undefined,
	stringsPart: string,
	edits?: CarriedRefEdits,
): void {
	const source = writer.source;
	if (!source) return;
	let styles: ReturnType<typeof parseStyles> | undefined;
	let original: SharedString[] | undefined;
	const styleTable = () =>
		(styles ??= parseStyles(stylesPart ? source.text(stylesPart) : undefined, []));
	for (const path of sheets) {
		const bytes = writer.peek(path);
		const xml =
			bytes instanceof Uint8Array
				? normalizeStrictMarkup(decodeXmlPartText(bytes))
				: source.text(path);
		if (!xml) throw new Error(`Cannot preserve missing sheet part ${path}.`);
		const doc = parseDataXml(xml, 'Excel macro or dialog sheet');
		let changed = false;
		const remapStyle = (node: XmlElement, attr: string) => {
			if (!node.hasAttribute(attr)) return;
			const value = node.getAttribute(attr) ?? '';
			const index = indexOf(value, 'style');
			const mapped = styleTable().xfMap[index];
			if (mapped === undefined) throw new Error(`Missing style ${index} in ${path}.`);
			if (mapped === index) return;
			node.setAttribute(attr, String(mapped));
			changed = true;
		};
		const remapCell = (cell: XmlElement) => {
			remapStyle(cell, 's');
			// A carried sheet cannot itself be shifted. Only explicit references to
			// another sheet follow edits. Keep shared followers and string literals intact.
			if (edits && hasCarriedRefEdits(edits)) {
				for (const formula of children(cell, 'f')) {
					const text = formula.textContent;
					if (!text || !text.includes('!') || elements(formula).length) continue;
					const updated = patchCarriedFormula(text, '', edits);
					if (updated === text) continue;
					formula.textContent = updated;
					changed = true;
				}
			}
			if (cell.getAttribute('t') !== 's') return;
			const value = children(cell, 'v')[0];
			if (!value) return;
			const index = indexOf(value.textContent ?? '', 'shared string');
			original ??= parseSharedStrings(source.text(stringsPart), styleTable().palette);
			const item = original[index];
			if (!item) throw new Error(`Missing shared string ${index} in ${path}.`);
			const mapped = strings.id(item.text, item.runs, item.phonetic);
			if (mapped === index) return;
			value.textContent = String(mapped);
			changed = true;
		};
		for (const cols of children(doc.documentElement, 'cols'))
			for (const col of children(cols, 'col')) remapStyle(col, 'style');
		for (const data of children(doc.documentElement, 'sheetData')) {
			for (const row of children(data, 'row')) {
				remapStyle(row, 's');
				for (const cell of children(row, 'c')) remapCell(cell);
			}
		}
		if (changed) writer.replace(path, buildXml(doc));
	}
}
