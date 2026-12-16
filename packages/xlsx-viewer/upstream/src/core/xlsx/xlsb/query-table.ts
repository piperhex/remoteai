// [MS-XLSB] 2.1.7.42. The query's field IDs and the corresponding list
// column IDs are separate. Never match them by their current display order.
import { NS } from '../../xml/index';
import { attrs, xstring, XML_HEADER } from '../write/xml-out';
import { RT } from './ids';
import { Cursor, readRecords } from './records';

function header(cursor: Cursor) {
	const flags = cursor.u32();
	const autoFormatId = cursor.u16();
	const connectionId = cursor.u32();
	const name = cursor.wide();
	if (
		!connectionId ||
		!name ||
		name.length > 255 ||
		(flags & 0xc0) === 0xc0 ||
		autoFormatId > 20 ||
		cursor.remaining
	)
		return;
	const set = (bit: number) => !!(flags & (1 << bit));
	const attributes = attrs({
		name: xstring(name),
		connectionId,
		autoFormatId,
		headers: set(0),
		rowNumbers: set(1),
		disableRefresh: set(2),
		backgroundRefresh: set(3),
		firstBackgroundRefresh: set(4),
		refreshOnLoad: set(5),
		growShrinkType: set(7) ? 'overwriteClear' : set(6) ? 'insertDelete' : 'insertClear',
		fillFormulas: set(8),
		removeDataOnSave: !set(9),
		disableEdit: set(10),
		preserveFormatting: set(11),
		adjustColumnWidth: set(12),
		intermediate: set(13),
		applyNumberFormats: set(14),
		applyFontFormats: set(15),
		applyAlignmentFormats: set(16),
		applyBorderFormats: set(17),
		applyPatternFormats: set(18),
		applyWidthHeightFormats: set(19),
	});
	return { connectionId, name, attributes };
}

function refresh(cursor: Cursor) {
	const flags = cursor.u16();
	const nextId = cursor.u32();
	const unboundColumnsLeft = cursor.u16();
	const unboundColumnsRight = cursor.u16();
	if (cursor.remaining || unboundColumnsLeft >= 16384 || unboundColumnsRight >= 16384) return;
	return attrs({
		preserveSortFilterLayout: !!(flags & 1),
		fieldIdWrapped: !!(flags & 8),
		headersInLastRefresh: !!(flags & 16),
		minimumVersion: (flags >> 5) & 31,
		nextId,
		unboundColumnsLeft,
		unboundColumnsRight,
	});
}

export function readQueryTable(
	bytes: Uint8Array,
	path: string,
	max: number,
	columns: ReadonlyMap<number, number> | undefined,
) {
	const records = readRecords(bytes, path, max);
	let at = 0;
	const take = (type: number) => {
		const record = records[at];
		if (record?.type !== type) return;
		at++;
		return new Cursor(record.data, path);
	};
	const end = (type: number) => take(type)?.remaining === 0;
	const first = take(RT.beginQsi);
	const info = first && header(first);
	if (!info) return;
	let extra = false;
	// Future extensions may add presentation or revision information.
	const extensions = () => {
		while (records[at]?.type === RT.frtBegin) {
			extra = true;
			let depth = 1;
			at++;
			while (depth && at < records.length) {
				const type = records[at++]!.type;
				if (type === RT.frtBegin) depth++;
				if (type === RT.frtEnd) depth--;
			}
			if (depth) return false;
		}
		return true;
	};
	const settings = take(RT.beginQsir);
	let body = '';
	if (settings) {
		const properties = refresh(settings);
		const list = take(RT.beginQsifs);
		if (!properties || !list || list.remaining !== 4) return;
		const count = list.u32();
		if (!count || count > 16384) return;
		const ids = new Set<number>();
		const bound = new Set<number>();
		let fields = '';
		for (let i = 0; i < count; i++) {
			const field = take(RT.beginQsif);
			if (!field) return;
			const flags = field.u32();
			const id = field.u32();
			const column = field.u32();
			const name = flags & 16 ? field.wide() : undefined;
			if (!id || ids.has(id) || field.remaining || !extensions() || !end(RT.endQsif)) return;
			ids.add(id);
			if (column) {
				if (columns?.get(column) !== id || bound.has(column)) return;
				bound.add(column);
			}
			fields += `<queryTableField${attrs({
				id,
				name: xstring(name),
				dataBound: !(flags & 1),
				fillFormulas: !!(flags & 2),
				rowNumbers: !!(flags & 4),
				clipped: !!(flags & 8),
				tableColumnId: column || undefined,
			})}/>`;
		}
		if (!end(RT.endQsifs) || (columns && bound.size !== columns.size)) return;
		body = `<queryTableRefresh${properties}><queryTableFields count="${count}">${fields}</queryTableFields>`;
		const deleted = take(RT.beginDeletedNames);
		if (deleted) {
			if (deleted.remaining !== 4) return;
			const removed = deleted.u32();
			if (!removed || removed > 16384) return;
			body += `<queryTableDeletedFields count="${removed}">`;
			for (let i = 0; i < removed; i++) {
				const entry = take(RT.beginDeletedName);
				const name = entry?.wide();
				if (!name || entry?.remaining || !end(RT.endDeletedName)) return;
				body += `<deletedField${attrs({ name: xstring(name) })}/>`;
			}
			if (!end(RT.endDeletedNames)) return;
			body += '</queryTableDeletedFields>';
		}
		if (!extensions() || !end(RT.endQsir)) return;
		body += '</queryTableRefresh>';
	} else if (columns?.size) return;
	if (take(RT.qsi15)) extra = true;
	if (!extensions() || !end(RT.endQsi) || at !== records.length) return;
	const xml = `${XML_HEADER}<queryTable xmlns="${NS.x}"${info.attributes}>${body}</queryTable>`;
	return { xml, name: info.name, id: info.connectionId, extra };
}
