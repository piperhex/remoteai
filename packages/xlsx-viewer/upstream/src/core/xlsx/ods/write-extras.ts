// meta.xml and settings.xml of a written .ods.
import type { Workbook } from '../model';
import { NS, esc } from './odf';

const XML = '<?xml version="1.0" encoding="UTF-8"?>';

export function metaXml(workbook: Workbook, flat = false): string {
	const p = workbook.properties;
	const el = (tag: string, value: string | undefined): string =>
		value ? `<${tag}>${esc(value)}</${tag}>` : '';
	const inner = `<office:meta><meta:generator>ooxml-core</meta:generator>${el('dc:title', p.title)}${el('dc:subject', p.subject)}${el('dc:description', p.description)}${el('dc:creator', p.creator)}${el('meta:creation-date', p.created?.replace(/Z$/, ''))}${el('dc:date', p.modified?.replace(/Z$/, ''))}${(
		p.keywords ?? ''
	)
		.split(/[,;]\s*/)
		.map((k) => el('meta:keyword', k.trim()))
		.join('')}</office:meta>`;
	return flat
		? inner
		: `${XML}<office:document-meta xmlns:office="${NS.office}" xmlns:meta="${NS.meta}" xmlns:dc="${NS.dc}" office:version="1.3">${inner}</office:document-meta>`;
}

const item = (name: string, type: string, value: string | number | boolean): string =>
	`<config:config-item config:name="${name}" config:type="${type}">${value}</config:config-item>`;

export function settingsXml(workbook: Workbook, flat = false): string {
	const active = workbook.sheets[workbook.activeSheet] ?? workbook.sheets[0];
	const tables = workbook.sheets
		.map((sheet) => {
			const freeze = sheet.view.freeze;
			const cols = freeze?.cols ?? 0;
			const rows = freeze?.rows ?? 0;
			return `<config:config-item-map-entry config:name="${esc(sheet.name)}">${[
				item('HorizontalSplitMode', 'short', cols ? 2 : 0),
				item('VerticalSplitMode', 'short', rows ? 2 : 0),
				item('HorizontalSplitPosition', 'int', cols),
				item('VerticalSplitPosition', 'int', rows),
				item('ActiveSplitRange', 'short', rows && cols ? 3 : rows ? 2 : cols ? 1 : 2),
				item('PositionLeft', 'int', 0),
				item('PositionRight', 'int', cols),
				item('PositionTop', 'int', 0),
				item('PositionBottom', 'int', rows),
				item('ZoomType', 'short', 0),
				item('ZoomValue', 'int', Math.round(sheet.view.zoom)),
			].join('')}</config:config-item-map-entry>`;
		})
		.join('');
	const inner = `<office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>${item('ViewId', 'string', 'view1')}${item('ActiveTable', 'string', esc(active?.name ?? ''))}${item('ShowGrid', 'boolean', active?.view.showGridLines !== false)}<config:config-item-map-named config:name="Tables">${tables}</config:config-item-map-named></config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set></office:settings>`;
	return flat
		? inner
		: `${XML}<office:document-settings xmlns:office="${NS.office}" xmlns:config="${NS.config}" office:version="1.3">${inner}</office:document-settings>`;
}
