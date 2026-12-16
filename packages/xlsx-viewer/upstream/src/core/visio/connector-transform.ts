import { parseVisioFormula, type VisioFormulaAst } from './formula';

/**
 * A Dynamic connector stays centred between its ends even when its local box has the
 * quarter-inch minimum extent. For that reason BeginX+Width/2 is NOT a midpoint.
 * Prove the coefficients from the ShapeSheet expression, never from the saved numbers.
 */
const basis = {
	PinX: { beginx: 0.5, endx: 0.5 },
	PinY: { beginy: 0.5, endy: 0.5 },
	Width: { beginx: -1, endx: 1 },
	Height: { beginy: -1, endy: 1 },
	LocPinX: { width: 0.5 },
	LocPinY: { height: 0.5 },
};
export type ConnectorTransformCell = keyof typeof basis;
const scalar = (node: VisioFormulaAst) =>
	node.kind === 'number' && node.unit === 'scalar' && [0.5, 1, 2].includes(node.value)
		? node.value
		: undefined;

export function matchesConnectorTransform(
	name: ConnectorTransformCell,
	formula: string | undefined,
): boolean {
	if (!formula) return false;
	let root: VisioFormulaAst;
	try {
		root = parseVisioFormula(formula, { maxLength: 256 });
	} catch {
		return false;
	}
	if (root.kind === 'call' && root.name === 'GUARD' && root.args.length === 1) root = root.args[0]!;
	else if (name !== 'LocPinX' && name !== 'LocPinY') return false;
	const remaining = new Map<string, number>(Object.entries(basis[name]));
	// Only sums, differences and scalar factors of two or one half. Bound the number of
	// terms so every intermediate coefficient is an exactly representable binary fraction.
	let budget = 20;
	function subtract(node: VisioFormulaAst, weight: number): boolean {
		if (--budget < 0) return false;
		if (node.kind === 'reference') {
			const { shapeId, cell } = node.reference;
			const key = cell.toLowerCase();
			if (shapeId !== undefined || !remaining.has(key)) return false;
			remaining.set(key, remaining.get(key)! - weight);
			return true;
		}
		if (node.kind === 'unary' && (node.operator === '-' || node.operator === '+'))
			return subtract(node.operand, node.operator === '-' ? -weight : weight);
		if (node.kind !== 'binary') return false;
		const { left, operator, right } = node;
		if (operator === '+' || operator === '-')
			return subtract(left, weight) && subtract(right, operator === '-' ? -weight : weight);
		const factor = scalar(right);
		if (operator === '/' && factor) return subtract(left, weight / factor);
		if (operator !== '*') return false;
		if (factor) return subtract(left, weight * factor);
		const multiplier = scalar(left);
		return !!multiplier && subtract(right, weight * multiplier);
	}
	return subtract(root, 1) && [...remaining.values()].every((value) => value === 0);
}

export const followsConnectorEnds = (
	formula: (name: ConnectorTransformCell) => string | undefined,
) =>
	(['PinX', 'PinY', 'Width', 'Height'] as const).every((name) =>
		matchesConnectorTransform(name, formula(name)),
	);
