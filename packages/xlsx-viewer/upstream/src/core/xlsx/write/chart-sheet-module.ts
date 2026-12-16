import { buildXml, elements, NS } from '../../xml/index';
import { parseDataXml } from '../read/limits';
import type { PackageWriter } from './package-writer';

/** A chart sheet has no grid writer. A first VBA project only needs its
 * stable name in sheetPr. Existing bindings must match the carried part. */
export function bindChartSheet(writer: PackageWriter, path: string, codeName: string): void {
	const source = writer.source?.text(path);
	if (!source) throw new Error('The chart sheet source is missing.');
	const doc = parseDataXml(source, 'Excel chart sheet');
	const root = doc.documentElement;
	if (root.localName !== 'chartsheet' || root.namespaceURI !== NS.x)
		throw new Error('Cannot bind a chart module to this sheet.');
	const properties = elements(root).filter(
		(item) => item.namespaceURI === NS.x && item.localName === 'sheetPr',
	);
	if (properties.length > 1) throw new Error('The chart sheet has conflicting properties.');
	let pr = properties[0];
	if (!pr) {
		pr = doc.createElementNS(NS.x, root.prefix ? `${root.prefix}:sheetPr` : 'sheetPr');
		root.insertBefore(pr, root.firstChild);
	}
	const current = pr.getAttribute('codeName');
	if (current === codeName) return;
	if (current) throw new Error('The chart sheet belongs to a different VBA module.');
	pr.setAttribute('codeName', codeName);
	writer.replace(path, buildXml(doc));
}
