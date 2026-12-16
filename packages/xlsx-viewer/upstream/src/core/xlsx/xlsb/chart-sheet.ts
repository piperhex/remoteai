// A chart sheet has no cell table. Project just its BIFF12 envelope and use
// the same carried-sheet path as a chart sheet opened from SpreadsheetML.
import { NS } from '../../xml/index';
import type { Worksheet } from '../model';
import { pageXml } from '../write/page-setup';
import { modernHashValues } from '../write/password-hash';
import { colorXml } from '../write/style-xml';
import { el } from '../write/xml-out';
import { RT } from './ids';
import { legacyHash, readAgile } from './protection';
import { Cursor, readRecords } from './records';
import { readHeaderFooter, readMargins } from './sheet-props';
import { toColor } from './styles';

function setupXml(cursor: Cursor): string {
	const paperSize = cursor.u32();
	const horizontalDpi = cursor.u32();
	const verticalDpi = cursor.u32();
	const copies = cursor.u32();
	const first = cursor.i16();
	const flags = cursor.u16();
	return el('pageSetup', {
		paperSize: paperSize || undefined,
		horizontalDpi,
		verticalDpi,
		copies,
		firstPageNumber: flags & 16 && first >= 0 ? first : undefined,
		useFirstPageNumber: !!(flags & 16) && first >= 0,
		orientation: flags & 8 ? 'default' : flags & 1 ? 'landscape' : 'portrait',
		blackAndWhite: !!(flags & 4),
		draft: !!(flags & 32),
	});
}

export function readChartSheet(
	sheet: Worksheet,
	bytes: Uint8Array,
	part: string,
	max: number,
	windowCount: number,
): { xml: string; id: string } | undefined {
	let id: string | undefined;
	let props = '';
	const views = new Map<number, string>([[0, el('sheetView', { workbookViewId: 0 })]]);
	let setup = '';
	let protection = '';
	let agile = false;
	for (const record of readRecords(bytes, part, max)) {
		const cursor = new Cursor(record.data, part);
		switch (record.type) {
			case RT.csProp: {
				const published = !!(cursor.u16() & 1);
				const color = toColor(cursor.color());
				const codeName = cursor.nullableWide();
				if (color) sheet.tabColor = color;
				if (codeName) sheet.codeName = codeName;
				props = el('sheetPr', { published, codeName: sheet.codeName }, colorXml(color, 'tabColor'));
				break;
			}
			case RT.csView: {
				const tabSelected = !!(cursor.u16() & 1);
				const zoom = cursor.u32();
				const workbookViewId = cursor.u32();
				if (workbookViewId < windowCount)
					views.set(
						workbookViewId,
						el('sheetView', {
							workbookViewId,
							tabSelected,
							zoomScale: zoom >= 10 && zoom <= 400 ? zoom : undefined,
						}),
					);
				break;
			}
			case RT.csProtection:
			case RT.csProtectionIso: {
				if (agile) break;
				agile = record.type === RT.csProtectionIso;
				const spin = agile ? cursor.u32() : 0;
				const password = agile ? undefined : legacyHash(cursor.u16());
				const content = !!cursor.u32();
				const objects = !!cursor.u32();
				const hash = agile ? readAgile(cursor, spin) : undefined;
				if (agile && !hash) return undefined;
				protection = el('sheetProtection', {
					content,
					objects,
					password,
					...modernHashValues(hash),
				});
				break;
			}
			case RT.margins:
				(sheet.pageSetup ??= {}).margins = readMargins(cursor);
				break;
			case RT.csPageSetup:
				setup = setupXml(cursor);
				break;
			case RT.beginHeaderFooter:
				readHeaderFooter(cursor, (sheet.pageSetup ??= {}));
				break;
			case RT.drawing:
				if (id) return undefined;
				id = cursor.nullableWide();
				break;
		}
	}
	if (!id) return undefined;
	const { margins, headerFooter } = pageXml(sheet);
	const xml = el(
		'chartsheet',
		{ xmlns: NS.x, 'xmlns:r': NS.r },
		props +
			el('sheetViews', {}, [...views.values()].join('')) +
			protection +
			margins +
			setup +
			headerFooter +
			el('drawing', { 'r:id': 'rId1' }),
	);
	return { xml, id };
}
