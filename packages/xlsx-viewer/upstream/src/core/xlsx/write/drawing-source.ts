import { NS, buildXml, elements, first, parseXml } from '../../xml/index';
import type { ChartObject } from '../model';
import { drawingContent, readAnchor } from '../read/drawing';
import { readFormControlFrame } from '../read/form-control';
import { selfContainedXml } from '../read/xml-util';
import { escapeAttr } from './xml-out';

/** Keep drawing-level compatibility declarations and children with no model entry.
 * Their positions count modelled anchors only, so a removed control stays removed. */
export function drawingShell(xml: string | undefined) {
	const siblings: { before: number; xml: string }[] = [];
	let attributes = '';
	if (xml) {
		const root = parseXml(xml, { label: 'XLSX drawing' }).documentElement;
		for (const attr of Array.from(root.attributes)) {
			if (['xmlns:xdr', 'xmlns:a', 'xmlns:r'].includes(attr.name)) continue;
			attributes += ` ${attr.name}="${escapeAttr(attr.value)}"`;
		}
		let before = 0;
		for (const child of elements(root)) {
			if (
				drawingContent(child) ||
				(child.localName === 'AlternateContent' && readFormControlFrame(child, readAnchor))
			) {
				before++;
				continue;
			}
			siblings.push({
				before: child.localName === 'extLst' ? Infinity : before,
				xml: selfContainedXml(child),
			});
		}
	}
	return { attributes, siblings };
}

/** A chart can be the target of Assign Macro. Replacing its frame would also
 * discard the stable shape id, hyperlink, protection and client data. */
export function patchChartFrame(xml: string, chart: ChartObject, relId: string): string {
	const root = parseXml(xml, { label: 'XLSX chart anchor' }).documentElement;
	const frame = first(root, 'graphicFrame', NS.xdr);
	const data = first(first(frame, 'graphic', NS.a), 'graphicData', NS.a);
	const ref = first(data, 'chart', NS.c);
	if (!ref) throw new Error('The original worksheet chart frame is unavailable.');
	ref.setAttributeNS(NS.r, 'r:id', relId);
	const identity = first(first(frame, 'nvGraphicFramePr', NS.xdr), 'cNvPr', NS.xdr);
	if (identity) {
		if (chart.name !== undefined) identity.setAttribute('name', chart.name);
		if (chart.description !== undefined) identity.setAttribute('descr', chart.description);
		else identity.removeAttribute('descr');
		if (chart.hidden) identity.setAttribute('hidden', '1');
		else identity.removeAttribute('hidden');
	}
	return buildXml(root);
}
