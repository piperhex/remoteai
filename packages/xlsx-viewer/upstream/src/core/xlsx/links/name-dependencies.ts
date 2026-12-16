import { FormulaError, normalizeLocalName, type FormulaAst } from '../formula/ast';
import { parseTokens } from '../formula/parser';
import { safeTokens } from '../formula/ref-text';
import type { Workbook } from '../model';
import { linksReadBy } from './external-refs';

const key = (name: string, sheet?: number) => `${sheet ?? ''}:${name.toLowerCase()}`;
type Use = (name: string, sheet?: string) => void;

/** LET values see the bindings before them. LAMBDA parameters are local to the body.
 * Use an explicit stack since binary expressions may have a very long left spine. */
function visitNames(root: FormulaAst, use: Use): void {
	type Frame = { node: FormulaAst; locals: ReadonlySet<string> };
	const pending: Frame[] = [{ node: root, locals: new Set() }];
	while (pending.length) {
		const { node, locals } = pending.pop()!;
		const push = (arg: FormulaAst) => pending.push({ node: arg, locals });
		switch (node.type) {
			case 'name':
				if (
					node.prefix?.book === undefined &&
					node.prefix?.sheet2 === undefined &&
					(node.prefix || !locals.has(normalizeLocalName(node.name)))
				)
					use(node.name, node.prefix?.sheet);
				break;
			case 'binary':
				push(node.left);
				push(node.right);
				break;
			case 'unary':
			case 'percent':
				push(node.operand);
				break;
			case 'invoke':
				push(node.callee);
				node.args.forEach(push);
				break;
			case 'call': {
				if (node.name !== 'LET' && node.name !== 'LAMBDA') {
					if (!locals.has(normalizeLocalName(node.rawName))) use(node.rawName);
					node.args.forEach(push);
					break;
				}
				let scope = locals;
				const last = node.args.length - 1;
				for (let i = 0; i < last; i++) {
					const parameter = node.args[i]!;
					if (node.name === 'LET') pending.push({ node: node.args[++i]!, locals: scope });
					if (parameter.type === 'name')
						scope = new Set(scope).add(normalizeLocalName(parameter.name));
				}
				if (last >= 0) pending.push({ node: node.args[last]!, locals: scope });
			}
		}
	}
}

function localReferences(formula: string, use: Use): void {
	const tokens = safeTokens(formula);
	if (!tokens) return;
	if (tokens.some((t) => t.kind === 'func' && /^(?:_xlfn\.)?(?:LET|LAMBDA)$/i.test(t.text))) {
		try {
			visitNames(parseTokens(tokens), use);
			return;
		} catch (error) {
			if (!(error instanceof FormulaError)) throw error;
		}
	}
	for (const token of tokens) {
		if (
			(token.kind === 'name' || token.kind === 'func') &&
			typeof token.value === 'string' &&
			token.prefix?.book === undefined &&
			token.prefix?.sheet2 === undefined
		)
			use(token.value, token.prefix?.sheet);
	}
}

/** Resolve sheet-local shadowing before following the reverse graph. A cycle
 * can reach a link, but each member of the cycle is visited only once. */
export function linkDependencies(workbook: Workbook, book: number) {
	const sheets = new Map(workbook.sheets.map((sheet, i) => [sheet.name.toLowerCase(), i]));
	const defined = new Set(workbook.definedNames.map((name) => key(name.name, name.localSheet)));
	const dependents = new Map<string, Set<string>>();
	const reaching = new Set<string>();
	function dependencies(formula: string, sheet?: number) {
		const result = new Set<string>();
		if (!defined.size) return result;
		localReferences(formula, (name, qualifier) => {
			const scope = qualifier === undefined ? sheet : sheets.get(qualifier.toLowerCase());
			if (qualifier !== undefined && scope === undefined) return;
			const local = key(name, scope);
			if (defined.has(local)) result.add(local);
			else if (defined.has(key(name))) result.add(key(name));
		});
		return result;
	}
	for (const name of workbook.definedNames) {
		const owner = key(name.name, name.localSheet);
		if (linksReadBy(name.formula).includes(book)) reaching.add(owner);
		for (const dep of dependencies(name.formula, name.localSheet)) {
			const readers = dependents.get(dep) ?? new Set<string>();
			readers.add(owner);
			dependents.set(dep, readers);
		}
	}
	for (const dep of reaching) for (const reader of dependents.get(dep) ?? []) reaching.add(reader);
	return {
		name: (name: string, sheet?: number) => reaching.has(key(name, sheet)),
		reads(formula: string, sheet: number) {
			if (linksReadBy(formula).includes(book)) return true;
			if (!reaching.size) return false;
			for (const dep of dependencies(formula, sheet)) if (reaching.has(dep)) return true;
			return false;
		},
	};
}
