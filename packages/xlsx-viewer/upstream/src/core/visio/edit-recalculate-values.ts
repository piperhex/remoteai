import { visioDateCacheSerialForFormula } from './date-cache';
import { attribute, child } from './sheet';
import { fail } from './package-common';
import { deferTextSize, textSizeFormula } from './edit-text-size-formula';
import {
	analyzeVisioFormula,
	evaluateVisioFormula,
	visioFormulaCachedValue,
	type VisioFormulaValue,
} from './formula';
import { VisioFormulaError } from './formula';
import { referenceKey } from './edit-recalculate-context';
import { inheritedInput } from './edit-recalculate-inherited';
import {
	indexContext,
	bound,
	isBooleanLiteral,
	key,
	type IndexedCell,
	type VisioRecalculationOptions,
} from './edit-recalculate-index';

const isUnsupportedFormula = (error: unknown): boolean =>
	error instanceof VisioFormulaError && error.code === 'unsupported';

// Exact error cache spellings specified by MS-VSDX Cell_Type.
const savedCellErrors = new Set(['#DIM!', '#DIV/0!', '#VALUE!', '#REF!', '#NUM!', '#N/A']);

/** Prove the indexed cell belongs to an ordinary local top-level shape. */
function ordinaryLocalShape(cells: ReadonlyMap<string, IndexedCell>, item: IndexedCell) {
	if (!item.shapeId || item.unsafe) return undefined;
	const node = cells.get(key({ ...item, cell: 'Width' }))?.node?.parentNode;
	if (!node || node.nodeType !== 1) return undefined;
	const shape = node as Element;
	const type = attribute(shape, 'Type');
	const page = shape.parentNode?.parentNode;
	if (
		shape.localName !== 'Shape' ||
		attribute(shape, 'ID') !== item.shapeId ||
		!page ||
		page.nodeType !== 1 ||
		(page as Element).localName !== 'PageContents' ||
		(type !== undefined && type !== 'Shape') ||
		shape.hasAttribute('Master') ||
		shape.hasAttribute('MasterShape') ||
		child(shape, 'ForeignData') ||
		child(shape, 'Shapes')
	)
		return undefined;
	return shape;
}

// MS-VSDX Is1D checks the presence of 1D transform cells, not their values.
function localOneDimensional(cells: ReadonlyMap<string, IndexedCell>, item: IndexedCell) {
	const shape = ordinaryLocalShape(cells, item);
	if (!shape) return undefined;
	return ['BeginX', 'BeginY', 'EndX', 'EndY'].some(
		(cell) => cells.get(key({ ...item, cell }))?.node?.parentNode === shape,
	);
}

/** Read-only bounded evaluation reused by cache recalculation and transform-source admission. */
export function createVisioCellEvaluator(
	cells: ReadonlyMap<string, IndexedCell>,
	options: VisioRecalculationOptions = {},
	verifyCaches = false,
): (id: string) => VisioFormulaValue {
	const active = new Set<string>(),
		values = new Map<string, VisioFormulaValue>();
	const context = options.context ?? indexContext(cells);
	let steps = bound(options.maxSteps, 100_000);
	const maxDepth = bound(options.maxDepth, 64);
	const evaluate = (id: string): VisioFormulaValue => {
		options.check?.();
		if (--steps < 0)
			fail('LIMIT_FORMULA_STEPS', 'ShapeSheet dependency evaluation limit exceeded.');
		const cached = values.get(id);
		if (cached) return cached;
		if (active.has(id)) fail('EDIT_FORMULA_CYCLE', 'Affected ShapeSheet dependency cycle.');
		if (active.size >= maxDepth)
			fail('LIMIT_FORMULA_DEPTH', 'ShapeSheet dependency depth limit exceeded.');
		const item = cells.get(id);
		if (
			options.follow &&
			!verifyCaches &&
			options.affected?.has(id) === false &&
			(!item || item.unsafe)
		) {
			const input = inheritedInput(cells, id, item, options.check);
			if (typeof input === 'string') return evaluate(input);
			if (input) {
				active.add(id);
				try {
					return evaluateCell(id, input, true);
				} finally {
					active.delete(id);
				}
			}
		}
		if (
			options.follow &&
			item?.fixedInput &&
			item.unsafe &&
			item.node &&
			options.affected &&
			!options.affected.has(id) &&
			!item.node.hasAttribute('E')
		) {
			// Not reached by the edit: a grouped, instanced or connected shape's cell is a plain input.
			const input = cachedInput(item);
			values.set(id, input);
			return input;
		}
		if (
			!item ||
			(item.unsafe &&
				(!item.node ||
					(!options.masterMovePins?.has(item.node) && !options.groupRotationCells?.has(item.node))))
		)
			fail(
				'EDIT_UNSUPPORTED_DEPENDENCY',
				item?.refusal
					? `Affected formula cannot be evaluated: ${item.refusal}`
					: 'Affected formula references missing, inherited or grouped cells.',
			);
		const savedError = attribute(item.node, 'E');
		if (savedError !== undefined) {
			// Only a stable, fully scoped dependency can supply a saved ShapeSheet error.
			// Do not recalculate, erase, or bypass the guard on an affected error cell.
			if (
				options.follow &&
				options.affected?.has(id) === false &&
				!item.keepCache &&
				!item.opaque &&
				!item.crossUnresolved &&
				savedCellErrors.has(savedError)
			)
				throw new VisioFormulaError(
					savedError === '#N/A'
						? 'na'
						: savedError === '#VALUE!'
							? 'saved-value-error'
							: 'saved-cell-error',
					'Saved ShapeSheet cell error',
				);
			fail('EDIT_FORMULA_ERROR', 'Affected ShapeSheet cell has an error cache.');
		}
		active.add(id);
		try {
			return evaluateCell(id, item);
		} finally {
			active.delete(id);
		}
	};
	const cachedInput = (item: IndexedCell): VisioFormulaValue =>
		visioFormulaCachedValue(
			attribute(item.node, 'V') ?? '',
			attribute(item.node, 'U') ??
				(item.unit === 'length' ? 'DL' : item.unit === 'angle' ? 'DA' : undefined),
		);
	const reported = new Set<string>();
	const stale = (id: string, item: IndexedCell) => {
		if (reported.has(id) || !options.affected?.has(id)) return;
		reported.add(id);
		const message = `Kept the cached value of ${item.cell} on shape ${item.shapeId || 'page'} (page ${item.pageId}): its formula cannot be evaluated here, so the value may be out of date until Visio recalculates it.`;
		// Once per transaction: the same cell met again by a later command is not reported again.
		if (!options.diagnostics?.some((item) => item.message === message))
			options.diagnostics?.push({ code: 'FORMULA_STALE', message });
	};
	const evaluateCell = (id: string, item: IndexedCell, inherited = false): VisioFormulaValue => {
		let result: VisioFormulaValue;
		if (options.follow && item.keepCache && item.node) {
			// A formula this evaluator cannot run: the cached result stands in, and the cell is reported.
			stale(id, item);
			result = cachedInput(item);
			values.set(id, result);
			return result;
		}
		const analysis = item.formula
			? analyzeVisioFormula(item.formula, {
					literalIndirect: true,
					...(item.shapeCategories ? { shapeCategories: item.shapeCategories } : {}),
				})
			: undefined;
		if (item.formula && item.node && analysis!.unsupportedFunctions.length) {
			if (!textSizeFormula(item.formula))
				fail('EDIT_UNSUPPORTED_FORMULA', 'Affected formula uses unsupported functions.');
			// A size measured from the shape's text: the cached value stands in until the text is
			// measured after the edit (edit-text-size.ts), which also refreshes what follows from it.
			deferTextSize(item.node, item.shapeId);
			result = visioFormulaCachedValue(attribute(item.node, 'V') ?? '', attribute(item.node, 'U'));
		} else if (item.formula) {
			if (analysis!.unsupportedFunctions.length)
				fail('EDIT_UNSUPPORTED_FORMULA', 'Affected formula uses unsupported functions.');
			try {
				result = evaluateVisioFormula(
					item.formula,
					(ref) =>
						isBooleanLiteral(ref)
							? { value: /^true$/i.test(ref.cell) ? 1 : 0, unit: 'scalar' }
							: evaluate(referenceKey(ref, item, context)),
					{
						...options.pageContext?.get(item.pageId),
						...(item.shapeCategories ? { shapeCategories: item.shapeCategories } : {}),
						oneDimensional: () => localOneDimensional(cells, item),
						objectType: () => (ordinaryLocalShape(cells, item) ? 72 : undefined),
						...(options.textOf
							? {
									textOf: (ref) => options.textOf!(item.pageId, ref.shapeId ?? item.shapeId),
								}
							: {}),
						onStep: () => {
							if (--steps < 0)
								fail('LIMIT_FORMULA_STEPS', 'ShapeSheet dependency evaluation limit exceeded.');
						},
					},
				);
			} catch (error) {
				// A function the evaluator does not model at run time keeps the cached result.
				if (inherited || !options.follow || !item.node || !isUnsupportedFormula(error)) {
					// A formula the evaluator cannot read (a computed page or document read) refuses as such.
					if (error instanceof VisioFormulaError && error.code === 'syntax')
						fail(
							'EDIT_UNSUPPORTED_DEPENDENCY',
							`Affected formula cannot be evaluated: ${error.message}`,
						);
					throw error;
				}
				stale(id, item);
				result = cachedInput(item);
			}
		} else
			result = visioFormulaCachedValue(
				attribute(item.node, 'V') ?? '',
				attribute(item.node, 'U') ??
					item.inheritedUnit ??
					(item.unit === 'length' ? 'DL' : item.unit === 'angle' ? 'DA' : undefined),
			);
		if (result.unit === 'scalar' && item.unit !== 'scalar') result = { ...result, unit: item.unit };
		const declared = attribute(item.node, 'U') ?? item.inheritedUnit;
		const expected = declared ? visioFormulaCachedValue('0', declared).unit : item.unit;
		if (result.unit !== expected)
			fail('EDIT_FORMULA_UNIT', 'Affected formula cache has incompatible units.');
		if (!Number.isFinite(result.value) || Math.abs(result.value) > 1e9)
			fail('EDIT_FORMULA_VALUE', 'Affected formula cache exceeds supported magnitude.');
		if (verifyCaches && item.node) {
			const cachedValue = visioFormulaCachedValue(attribute(item.node, 'V') ?? '', declared);
			const cacheSerial =
				item.formula && declared?.toUpperCase() === 'DATE'
					? visioDateCacheSerialForFormula(item.formula, result.value)
					: result.value;
			if (Math.abs(cachedValue.value - cacheSerial) > 1e-10 * Math.max(1, Math.abs(cacheSerial)))
				fail('EDIT_FORMULA_CACHE', 'Source formula and numeric cache disagree.');
		}
		values.set(id, result);
		return result;
	};
	return (id) => {
		try {
			return evaluate(id);
		} catch (error) {
			if (
				error instanceof VisioFormulaError &&
				(error.code === 'na' || error.code === 'saved-cell-error')
			)
				fail('EDIT_FORMULA_ERROR', 'Affected ShapeSheet formula has an unhandled cell error.');
			throw error;
		}
	};
}
