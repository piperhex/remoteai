// Static check for formulas whose result depends on dynamic-array evaluation, so a writer can
// store them as dynamic arrays and a pre-dynamic-array reader does not reduce them by implicit
// intersection.
import { FormulaError, type FormulaAst } from './ast';
import { getFunction } from './functions/registry';
import { paramKind } from './functions/types';
import { parseFormula } from './parser';

/** Functions that evaluate their arguments as arrays even in pre-dynamic-array Excel. */
const NATIVE_ARRAY = new Set(['SUMPRODUCT', 'MMULT', 'TRANSPOSE', 'LOOKUP', 'INDEX', 'MATCH']);

interface Scan {
	/** The node can produce more than one value. */
	multi: boolean;
	/** Some sub-expression reduces a multi-valued operand where legacy Excel would intersect. */
	needs: boolean;
}

function scan(node: FormulaAst, native: boolean): Scan {
	switch (node.type) {
		case 'ref':
			return { multi: !!node.spill || (!!node.ref && node.ref.kind !== 'cell'), needs: false };
		case 'array':
			return { multi: node.rows.length > 1 || (node.rows[0]?.length ?? 0) > 1, needs: false };
		case 'structured':
			return { multi: !node.ref.specials.includes('#This Row'), needs: false };
		case 'unary':
		case 'percent': {
			const inner = scan(node.operand, native);
			if (node.type === 'unary' && node.op === '@') return { multi: false, needs: inner.needs };
			return { multi: inner.multi, needs: inner.needs || (inner.multi && !native) };
		}
		case 'binary': {
			// Walk the left spine so long operator chains do not recurse once per term.
			const spine: Extract<FormulaAst, { type: 'binary' }>[] = [];
			let leftmost: FormulaAst = node;
			while (leftmost.type === 'binary') {
				spine.push(leftmost);
				leftmost = leftmost.left;
			}
			let l = scan(leftmost, native);
			for (let i = spine.length - 1; i >= 0; i--) {
				const op = (spine[i] as (typeof spine)[number]).op;
				const r = scan((spine[i] as (typeof spine)[number]).right, native);
				if (op === ':' || op === ' ' || op === ',') l = { multi: true, needs: l.needs || r.needs };
				else {
					const multi = l.multi || r.multi;
					l = { multi, needs: l.needs || r.needs || (multi && !native) };
				}
			}
			return l;
		}
		case 'call': {
			const spec = getFunction(node.name);
			const inner = native || NATIVE_ARRAY.has(node.name);
			let needs = false;
			let multi = false;
			node.args.forEach((arg, i) => {
				const s = scan(arg, inner);
				needs ||= s.needs;
				// A multi-cell reference there is #VALUE!, never a lifted or intersected value.
				if (spec?.scalarRefParams?.includes(i) && isReference(arg)) return;
				if (spec && !spec.lazy && paramKind(spec, i) === 'value' && s.multi) {
					multi = true;
					if (!inner) needs = true;
				}
			});
			return { multi, needs };
		}
		case 'invoke':
			return { multi: true, needs: true };
		default:
			return { multi: false, needs: false };
	}
}

/** A node that yields a reference (not an array): a cell or range, a table column, a range operator. */
function isReference(node: FormulaAst): boolean {
	return (
		node.type === 'ref' ||
		node.type === 'structured' ||
		(node.type === 'binary' && (node.op === ':' || node.op === ' ' || node.op === ','))
	);
}

/**
 * Whether a formula needs dynamic-array evaluation to keep its meaning: it returns several
 * values, or applies an operator or a single-value parameter to a range or array outside the
 * functions that take arrays natively (`SUM(A1:A3*B1:B3)`). Unparsable formulas report false.
 */
export function needsArrayEvaluation(formula: string): boolean {
	let ast: FormulaAst;
	try {
		ast = parseFormula(formula);
	} catch (e) {
		if (e instanceof FormulaError) return false;
		throw e;
	}
	const result = scan(ast, false);
	return result.needs || result.multi;
}
