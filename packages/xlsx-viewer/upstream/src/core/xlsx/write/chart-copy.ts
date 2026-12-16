// The chart part of a chart a sheet copy made. The copy has no part of its own
// in the source package, so a save wrote it from the model alone: tick marks, the chart style part
// and the axis ids the model does not hold were lost. The copy now starts from the part it was
// copied from, exactly as an edited chart does (`editedChartPart`), under a part name of its own,
// with its own copy of each part the source chart relates to directly (its style and colour parts).
import type { ChartObject } from '../model';
import { CONTENT_TYPES } from '../read/package';
import { writeChartColorStyle } from './chart-colors';
import { RelationshipSet, type PackageWriter } from './package-writer';

/** Directory of a part name with a trailing slash, and its name split around the number. */
const SPLIT = /^(.*\/)?([^/]*?)(\d*)(\.[^./]+)$/;

/** A free name beside `part` (`xl/charts/style1.xml` gives `xl/charts/style2.xml`). */
function siblingName(writer: PackageWriter, part: string): string {
	const found = SPLIT.exec(part);
	const taken = new Set(writer.source?.parts.keys() ?? []);
	if (!found) return writer.uniqueName((n) => `${part}.${n}`, taken);
	const [, dir = '', stem = '', , ext = ''] = found;
	return writer.uniqueName((n) => `${dir}${stem}${n}${ext}`, taken);
}

/**
 * Writes the chart a copy holds from the source part `from` and returns its part name.
 * `edited` is the part's text with the copy's own edits, when it differs from the source's.
 */
export function writeCopiedChartPart(
	writer: PackageWriter,
	chart: ChartObject,
	from: string,
	edited: string | undefined,
	relativeTarget: (fromPart: string, toPart: string) => string,
): string {
	const source = writer.source!;
	const part = writer.uniqueName((n) => `xl/charts/chart${n}.xml`, new Set(source.parts.keys()));
	const bytes = source.bytes(from);
	writer.add(part, edited ?? bytes ?? '', CONTENT_TYPES.chart);
	const rels = new RelationshipSet();
	for (const [id, rel] of source.rels(from)) {
		const target = rel.mode === 'External' ? undefined : source.target(from, rel);
		if (!target || !source.has(target)) {
			rels.keep(id, rel);
			continue;
		}
		const next = siblingName(writer, target);
		writer.carry(target, next);
		rels.keep(id, { ...rel, target: relativeTarget(part, next) });
	}
	writeChartColorStyle(writer, part, chart, { from, rels });
	writer.rels(part, rels);
	return part;
}
