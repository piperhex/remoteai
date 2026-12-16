import { RELATIONSHIP_TYPES } from '../../opc/index';
import { NS, buildXml, children, first, parseXml, relAttr } from '../../xml/index';
import { formatRange, parseRange } from '../address';
import type { PivotTable, Workbook } from '../model';
import type { SourceIndex } from '../read/package';
import { selfContainedXml } from '../read/xml-util';
import { PackageWriter, RelationshipSet } from '../write/package-writer';
import { relativeTarget } from '../write/drawing';
import { pivotCacheData, pivotCacheDefinitionXml, pivotCacheRecordsXml } from './cache-xml';
import { pivotTableXml } from './table-xml';
import { pivotChartTable, pivotComboIndices, pivotUsesPlotMapping } from './chart-binding';
import type { PivotChartFormats } from './chart-formats';
import { addCacheSiblings, slicerIdentityDropped } from './write-sharing';

const TYPES = {
	table: 'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml',
	definition:
		'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml',
	records: 'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml',
};

/** One save's part/cache identities. Unmodified and unsupported source parts remain verbatim. */
export class PivotWritePlan {
	private readonly tableParts = new Map<PivotTable, string>();
	readonly cachesXml: string | undefined;
	constructor(
		writer: PackageWriter,
		workbook: Workbook,
		source: SourceIndex | undefined,
		bookPart: string,
		bookRels: RelationshipSet,
		reserved: ReadonlySet<string>,
		/** Gives a value field's number format its `numFmtId` in the workbook's styles. */
		numberFormatId?: (code: string) => number,
	) {
		const chartFormats = new Map<PivotTable, PivotChartFormats>();
		const rewrite = new Set<PivotTable>();
		for (const sheet of workbook.sheets)
			for (const drawing of sheet.drawings) {
				if (drawing.kind !== 'chart' || !drawing.chartSpace?.pivotSource) continue;
				const binding = pivotChartTable(workbook, drawing);
				if (!binding) continue;
				if (drawing.partName && (!binding.pivot.dirty || drawing.editBlocked)) continue;
				const formats = pivotUsesPlotMapping(drawing.chartSpace)
					? pivotComboIndices(drawing.chartSpace)
					: drawing.series.length;
				if (formats === undefined) continue;
				let entries = chartFormats.get(binding.pivot);
				if (!entries) chartFormats.set(binding.pivot, (entries = new Map()));
				entries.set(drawing.chartSpace.pivotSource.formatId, formats);
				if (!drawing.partName) rewrite.add(binding.pivot);
			}
		addCacheSiblings(workbook, rewrite);
		const sourceCaches = source?.text(bookPart)
			? children(
					first(parseXml(source.text(bookPart)!).documentElement, 'pivotCaches', NS.x) ??
						parseXml('<root/>').documentElement,
					'pivotCache',
					NS.x,
				)
			: [];
		const retained = new Set<number>();
		const owns = workbook.sheets.some((sheet) => sheet.pivotTables !== undefined);
		for (const sheet of workbook.sheets)
			if (source && sheet.partName)
				for (const rel of source.rels(sheet.partName).values()) {
					if (rel.type !== RELATIONSHIP_TYPES.pivotTable) continue;
					const part = source.target(sheet.partName, rel);
					if (!part) continue;
					const pivot = sheet.pivotTables?.find((entry) => entry.partName === part);
					if (
						(pivot && (pivot.dirty || rewrite.has(pivot))) ||
						(!pivot && sheet.preserved.get('source:pivotTables')?.includes(part))
					)
						continue;
					const xml = source.text(part);
					if (xml) retained.add(Number(parseXml(xml).documentElement.getAttribute('cacheId')));
				}
		const entries: string[] = [];
		for (const node of sourceCaches) {
			const id = Number(node.getAttribute('cacheId'));
			if (owns && !retained.has(id)) continue;
			const rid = relAttr(node, 'id');
			const rel = rid && source?.rels(bookPart).get(rid);
			const part = rel && source?.target(bookPart, rel);
			if (rel && rid && part) {
				bookRels.keep(rid, rel);
				writer.carry(part);
				entries.push(selfContainedXml(node));
			}
		}
		let cacheId =
			Math.max(
				-1,
				...sourceCaches
					.map((node) => Number(node.getAttribute('cacheId')))
					.filter((id) => Number.isInteger(id) && id >= 0),
			) + 1;
		// Reports that shared a cache when loaded share one again when their caches still match.
		const written = new Map<string, { definition: string; cacheId: number }>();
		const plans: {
			pivot: PivotTable;
			cache: ReturnType<typeof pivotCacheData>;
			recordsXml: string;
			definitionXml: string;
		}[] = [];
		for (const sheet of workbook.sheets)
			for (const pivot of sheet.pivotTables ?? []) {
				if (pivot.partName && !pivot.dirty && !rewrite.has(pivot)) {
					this.tableParts.set(pivot, pivot.partName);
					continue;
				}
				const cache = pivotCacheData(pivot);
				// The records relationship is the cache part's only one, so its id is fixed.
				plans.push({
					pivot,
					cache,
					recordsXml: pivotCacheRecordsXml(pivot, cache),
					definitionXml: pivotCacheDefinitionXml(pivot, workbook, cache, 'rId1', numberFormatId),
				});
			}
		const keyOf = ({ pivot, definitionXml, recordsXml }: (typeof plans)[number]) =>
			pivot.cacheId === undefined
				? undefined
				: `${pivot.cacheId}\u0000${definitionXml}\u0000${recordsXml}`;
		const planOf = new Map(plans.map((plan) => [plan.pivot, plan]));
		const dropped = slicerIdentityDropped(
			workbook,
			plans.map((plan) => plan.pivot),
			(pivot) => keyOf(planOf.get(pivot)!) ?? pivot.name,
		);
		for (const plan of plans)
			if (dropped.has(plan.pivot)) {
				const { slicerCacheId: _id, ...bare } = plan.pivot;
				plan.definitionXml = pivotCacheDefinitionXml(
					bare,
					workbook,
					plan.cache,
					'rId1',
					numberFormatId,
				);
			}
		for (const plan of plans) {
			const { pivot, cache, recordsXml, definitionXml } = plan;
			const table =
				pivot.partName ?? writer.uniqueName((n) => `xl/pivotTables/pivotTable${n}.xml`, reserved);
			const key = keyOf(plan);
			let shared = key === undefined ? undefined : written.get(key);
			if (!shared) {
				const definition = writer.uniqueName(
					(n) => `xl/pivotCache/pivotCacheDefinition${n}.xml`,
					reserved,
				);
				const records = writer.uniqueName(
					(n) => `xl/pivotCache/pivotCacheRecords${n}.xml`,
					reserved,
				);
				const cacheRels = new RelationshipSet();
				const recordRel = cacheRels.add(
					`${NS.r}/pivotCacheRecords`,
					relativeTarget(definition, records),
				);
				writer.add(records, recordsXml, TYPES.records);
				writer.add(
					definition,
					recordRel === 'rId1'
						? definitionXml
						: definitionXml.replace(' r:id="rId1"', ` r:id="${recordRel}"`),
					TYPES.definition,
				);
				writer.rels(definition, cacheRels);
				const rid = bookRels.add(
					RELATIONSHIP_TYPES.pivotCacheDefinition,
					relativeTarget(bookPart, definition),
				);
				shared = { definition, cacheId: cacheId++ };
				entries.push(`<pivotCache cacheId="${shared.cacheId}" r:id="${rid}"/>`);
				if (key !== undefined) written.set(key, shared);
			}
			writer.add(
				table,
				pivotTableXml(pivot, shared.cacheId, cache, chartFormats.get(pivot), numberFormatId),
				TYPES.table,
			);
			const tableRels = new RelationshipSet();
			tableRels.add(
				RELATIONSHIP_TYPES.pivotCacheDefinition,
				relativeTarget(table, shared.definition),
			);
			writer.rels(table, tableRels);
			this.tableParts.set(pivot, table);
		}
		this.cachesXml = owns
			? entries.length
				? `<pivotCaches>${entries.join('')}</pivotCaches>`
				: ''
			: undefined;
	}
	writeSheet(
		writer: PackageWriter,
		sheet: Workbook['sheets'][number],
		part: string,
		rels: RelationshipSet,
	): void {
		for (const entry of sheet.carriedPivots ?? []) {
			if (!writer.has(entry.part)) continue;
			const xml = writer.source?.text(entry.part);
			if (!xml) continue;
			const document = parseXml(xml);
			const node = first(document.documentElement, 'location', NS.x);
			const before = parseRange(node?.getAttribute('ref') ?? '');
			if (!node || !before) continue;
			const { start, end } = entry.location;
			const ref = formatRange({ start: { ...start, row: start.row + entry.pageRows }, end });
			if (ref === formatRange(before)) continue;
			node.setAttribute('ref', ref);
			writer.replace(entry.part, buildXml(document));
		}
		for (const pivot of sheet.pivotTables ?? []) {
			const table = this.tableParts.get(pivot)!;
			writer.carry(table);
			rels.add(RELATIONSHIP_TYPES.pivotTable, relativeTarget(part, table));
		}
	}
}
