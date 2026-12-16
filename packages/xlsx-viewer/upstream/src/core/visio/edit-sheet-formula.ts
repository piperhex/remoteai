import { analyzeVisioFormula, parseVisioFormula } from './formula';
import { executableCellFormula } from './cell-formula';
import { attribute } from './sheet';

/** The sections whose rows are named values that other formulas read as `User.name`. */
const NAMED_SECTIONS = new Set(['User', 'Property', 'Scratch']);

/**
 * Whether `node` is a cell of a page or document sheet that an edit recalculates itself (edit
 * recalculation saves it with its part): a named value whose formula parses with qualifiers and
 * has dependencies a recalculation can name. Any other formula in those parts keeps being refused
 * when it may depend on an edited cell, because nothing would refresh it.
 */
export function isRecalculatedSheetCell(node: Element, root: Element): boolean {
	if (root.localName !== 'Pages' && root.localName !== 'VisioDocument') return false;
	const row = node.parentNode as Element | null;
	const section = row?.parentNode as Element | null;
	if (
		node.localName !== 'Cell' ||
		row?.localName !== 'Row' ||
		section?.localName !== 'Section' ||
		!NAMED_SECTIONS.has(attribute(section, 'N') ?? '')
	)
		return false;
	const source = executableCellFormula(attribute(node, 'F'));
	if (!source) return false;
	try {
		const analysis = analyzeVisioFormula(parseVisioFormula(source, { qualified: true }), {
			literalIndirect: true,
		});
		return !analysis.dynamic && analysis.unsupportedFunctions.length === 0;
	} catch {
		return false;
	}
}
