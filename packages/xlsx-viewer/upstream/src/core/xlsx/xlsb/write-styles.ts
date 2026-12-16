import type JSZip from 'jszip';
import { deepEqual } from '../../opc/model-equality';
import { binaryStyleMap } from '../binary-changes';
import type { Alignment, Font, Workbook } from '../model';
import { RT } from './ids';
import { readRecords } from './records';
import type { BinaryPackage } from './source';
import { UNDERLINES } from './style-values';
import { HORIZONTAL, VERTICAL } from './styles';
import { borderIndex, fillIndex, writeColor } from './write-colors';
import { BinaryNumberFormats } from './write-number-formats';
import { writeWide } from './write-rich-string';
import { appendPools, refuseStyle, StylePool, view } from './write-style-pool';

/** [MS-XLSB] 2.4.878. Keep fJustLast and fMergeCell, which are not part of
 * the alignment model. General and bottom use the default enum positions. */
function align(record: DataView, value: Alignment = {}): void {
	const horizontal = HORIZONTAL.indexOf(
		value.horizontal === 'general' ? undefined : value.horizontal,
	);
	const vertical = VERTICAL.indexOf(value.vertical === 'bottom' ? undefined : value.vertical);
	const rotation = value.textRotation ?? 0;
	const indent = value.indent ?? 0;
	const order = value.readingOrder ?? 0;
	if (
		horizontal < 0 ||
		vertical < 0 ||
		!Number.isInteger(rotation) ||
		rotation < 0 ||
		(rotation > 180 && rotation !== 255) ||
		!Number.isInteger(indent) ||
		indent < 0 ||
		indent > 250 ||
		!Number.isInteger(order) ||
		order < 0 ||
		order > 2
	)
		refuseStyle();
	record.setUint8(10, rotation);
	record.setUint8(11, indent);
	record.setUint16(
		12,
		(record.getUint16(12, true) & 0xf280) |
			horizontal |
			(vertical << 3) |
			(order << 10) |
			(value.wrapText ? 64 : 0) |
			(value.shrinkToFit ? 256 : 0),
		true,
	);
}

/** [MS-XLSB] 2.4.690. Keep the source charset, flags and weight unless
 * explicitly edited. Only the final XLWideString changes record size. */
function fontIndex(pool: StylePool, index: number, old: Font, next: Font): number {
	let bytes = pool.template(index);
	if (bytes.length < 27 || bytes.length !== 25 + 2 * view(bytes).getUint32(21, true)) refuseStyle();
	if (next.name !== old.name) {
		if (!next.name || next.name.length > 31 || next.name.includes('\0')) refuseStyle();
		const resized = new Uint8Array(25 + 2 * next.name.length);
		resized.set(bytes.subarray(0, 21));
		writeWide(view(resized), 21, next.name);
		bytes = resized;
	}
	const record = view(bytes);
	if (old.family !== next.family) {
		const family = next.family ?? 0;
		if (!Number.isInteger(family) || family < 0 || family > 5) refuseStyle();
		record.setUint8(9, family);
	}
	if (old.scheme !== next.scheme)
		record.setUint8(20, next.scheme === 'major' ? 1 : next.scheme === 'minor' ? 2 : 0);
	if (old.size !== next.size) {
		const size = (next.size ?? 0) * 20;
		if (!Number.isInteger(size) || size < 20 || size > 8191) refuseStyle();
		record.setUint16(0, size, true);
	}
	if (next.bold !== old.bold) record.setUint16(4, next.bold ? 700 : 400, true);
	if (!deepEqual(next.color, old.color)) writeColor(record, 12, next.color);
	record.setUint16(
		2,
		(record.getUint16(2, true) & ~10) | (next.italic ? 2 : 0) | (next.strike ? 8 : 0),
		true,
	);
	if (next.vertAlign !== old.vertAlign)
		record.setUint16(
			6,
			next.vertAlign === 'superscript' ? 1 : next.vertAlign === 'subscript' ? 2 : 0,
			true,
		);
	const underline = next.underline
		? Number(Object.keys(UNDERLINES).find((key) => UNDERLINES[Number(key)] === next.underline))
		: 0;
	if (!Number.isInteger(underline)) refuseStyle();
	if (next.underline !== old.underline) record.setUint8(8, underline);
	return pool.append(bytes, index);
}

/** Append only records used by an edited cell. Unused intermediate editor
 * styles need no representation. Original indexes remain valid for charts,
 * formulas, rich strings, row defaults and parts we cannot interpret. */
export async function prepareBinaryStyles(
	zip: JSZip,
	source: BinaryPackage,
	base: Workbook,
	book: Workbook,
) {
	const { styles: path, xfMap, limits } = source;
	if (
		!path ||
		path === source.main ||
		path === source.strings ||
		[...source.worksheets.values()].includes(path)
	)
		refuseStyle();
	const stylesPath = path;
	const raw = await zip.file(path)?.async('uint8array');
	if (!raw) refuseStyle();
	const bytes = Uint8Array.from(raw);
	const records = readRecords(bytes, path, limits.maxXmlElements);
	const xfs = new StylePool(records, RT.beginCellXfs, RT.endCellXfs, RT.xf, 0xff96);
	if (xfs.items.length !== xfMap.length) refuseStyle();
	let fonts: StylePool | undefined;
	let fills: StylePool | undefined;
	let borders: StylePool | undefined;
	const originals = binaryStyleMap(xfMap);
	let formats: BinaryNumberFormats | undefined;
	const assigned = new Map<string, number>();
	function resolve(parent: number, id: number): number {
		const previous = xfMap[parent];
		const old = previous === undefined ? undefined : base.styles[previous];
		const next = book.styles[id];
		if (!next || !old || !Number.isSafeInteger(id)) refuseStyle();
		if (previous === id) return parent;
		const existing = originals.get(id);
		if (existing !== undefined && existing >= 0) return existing;
		const key = parent + '/' + id;
		const cached = assigned.get(key);
		if (cached !== undefined) return cached;
		const data = xfs.template(parent);
		const record = view(data);
		if (
			data.length !== 16 ||
			record.getUint16(0, true) === 0xffff ||
			old.cellStyleName !== next.cellStyleName ||
			old.pivotButton !== next.pivotButton
		)
			refuseStyle();
		let flags = record.getUint16(14, true);
		if (old.numFmt !== next.numFmt || old.declaredNumFmt !== next.declaredNumFmt) {
			formats ??= new BinaryNumberFormats(records, stylesPath);
			record.setUint16(2, formats.resolve(next), true);
			flags |= 1;
		}
		if (!deepEqual(old.font, next.font)) {
			fonts ??= new StylePool(records, RT.beginFonts, RT.endFonts, RT.font, 0xffd3);
			record.setUint16(4, fontIndex(fonts, record.getUint16(4, true), old.font, next.font), true);
			flags |= 2;
		}
		if (!deepEqual(old.alignment, next.alignment)) {
			align(record, next.alignment);
			flags |= 4;
		}
		if (!deepEqual(old.border, next.border)) {
			borders ??= new StylePool(records, RT.beginBorders, RT.endBorders, RT.border, 0xff96);
			record.setUint16(
				8,
				borderIndex(borders, record.getUint16(8, true), old.border, next.border),
				true,
			);
			flags |= 8;
		}
		if (!deepEqual(old.fill, next.fill)) {
			fills ??= new StylePool(records, RT.beginFills, RT.endFills, RT.fill, 0xff97);
			record.setUint16(6, fillIndex(fills, record.getUint16(6, true), next.fill), true);
			flags |= 16;
		}
		if (!deepEqual(old.protection, next.protection)) {
			record.setUint16(
				12,
				(record.getUint16(12, true) & ~0x3000) |
					(next.protection?.locked === false ? 0 : 0x1000) |
					(next.protection?.hidden ? 0x2000 : 0),
				true,
			);
			flags |= 32;
		}
		if (old.quotePrefix !== next.quotePrefix)
			record.setUint16(
				12,
				(record.getUint16(12, true) & 0x7fff) | (next.quotePrefix ? 0x8000 : 0),
				true,
			);
		record.setUint16(14, flags, true);
		const index = xfs.append(data, parent);
		assigned.set(key, index);
		return index;
	}
	return {
		resolve,
		commit(changed: Map<string, Uint8Array>) {
			if (changed.has(path)) refuseStyle();
			const pools = [fonts, borders, fills, xfs, formats].filter(
				(pool): pool is StylePool | BinaryNumberFormats => !!pool,
			);
			const result = appendPools(
				bytes,
				pools,
				limits.maxPartBytes,
				limits.maxXmlElements - records.length,
			);
			if (result) changed.set(path, result);
		},
	};
}
