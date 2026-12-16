import { NS, buildXml, children, first, parseXml, type XmlElement } from '../../xml/index';
import type { DifferentialStyle } from '../model';
import type { StyleWriter } from '../write/styles';
import { xstring } from '../write/xml-out';
import type { Cursor } from './records';

// The first three differential formats are common to BrtBeginList and
// BrtBeginListCol. Only the table itself has the three border attributes.
const DXFS = [
	'headerRowDxfId',
	'dataDxfId',
	'totalsRowDxfId',
	'tableBorderDxfId',
	'headerRowBorderDxfId',
	'totalsRowBorderDxfId',
];
const STYLES = ['headerRowCellStyle', 'dataCellStyle', 'totalsRowCellStyle'];

class Attributes {
	readonly text = new Map<string, string>();
	readonly formats = new Map<string, number>();

	readFormats(cursor: Cursor, count: 3 | 6): void {
		for (let i = 0; i < count; i++) {
			const id = cursor.u32();
			if (id !== 0xffffffff) this.formats.set(DXFS[i]!, id);
		}
	}

	readStyles(cursor: Cursor): void {
		for (const key of STYLES) {
			const name = cursor.nullableWide();
			if (name) this.text.set(key, xstring(name));
		}
	}

	apply(
		node: XmlElement,
		styles: StyleWriter | undefined,
		dxfs: readonly (DifferentialStyle | undefined)[],
		unsupported: Set<string>,
	): void {
		for (const [name, value] of this.text) node.setAttribute(name, value);
		for (const [name, id] of this.formats) {
			const style = dxfs[id];
			if (style && styles) node.setAttribute(name, String(styles.dxfId(style)));
			else unsupported.add('table differential formats');
		}
	}
}

/** Keep attributes outside the editable table model in its original XML slot.
 * Later column moves match that slot by sourceId, just as on an XLSX import. */
export class BinaryTableMetadata {
	readonly table = new Attributes();
	readonly columns = new Map<number, Attributes>();
	readonly queryFields = new Map<number, number>();
	query = false;

	column(id: number): Attributes {
		const attrs = new Attributes();
		this.columns.set(id, attrs);
		return attrs;
	}

	get needsStyles(): boolean {
		if (this.table.formats.size) return true;
		for (const column of this.columns.values()) if (column.formats.size) return true;
		return false;
	}

	apply(
		xml: string,
		styles: StyleWriter | undefined,
		dxfs: readonly (DifferentialStyle | undefined)[],
		unsupported: Set<string>,
	): string {
		if (
			!this.needsStyles &&
			!this.table.text.size &&
			![...this.columns.values()].some((col) => col.text.size)
		)
			return xml;
		const doc = parseXml(xml);
		const root = doc.documentElement;
		this.table.apply(root, styles, dxfs, unsupported);
		const list = first(root, 'tableColumns', NS.x);
		if (list)
			for (const node of children(list, 'tableColumn', NS.x)) {
				const id = Number(node.getAttribute('id'));
				this.columns.get(id)?.apply(node, styles, dxfs, unsupported);
			}
		return buildXml(doc);
	}
}
