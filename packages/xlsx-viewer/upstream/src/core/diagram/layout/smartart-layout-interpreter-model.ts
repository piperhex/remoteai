/**
 * SmartArt DiagramML interpreter - shared model helpers.
 *
 * These back the *real* (partial) layout interpreter that walks a parsed
 * `dgm:layoutDef` (`DiagramLayoutDefinition`) and produces per-node
 * geometry for the common `dgm:alg` families, instead of the legacy
 * name-based family switch. Pure TypeScript - no framework code, no DOM.
 *
 * Scope / honesty: the typed layout model flattens `dgm:forEach` / `dgm:choose`
 * wrappers when collecting nested `layoutNode`s (see
 * `smartart-layout-definition.ts`), so this interpreter does NOT run the full
 * recursive control-flow / constraint-reference solver. Instead it reads the
 * primary `dgm:alg` type to pick an arrangement family (lin / cycle /
 * hierRoot|hierChild / pyra / snake), reads the arranger's direction params
 * (`linDir`, `stAng`, `spanAng`), applies the scalar `dgm:constr` factors
 * (sp / sibSp / begPad / endPad and w/h aspect), and arranges the *actual
 * data-model nodes* accordingly. When the definition contains no recognised
 * arrangement algorithm the interpreter declines (`undefined`) and the caller
 * keeps the legacy approximation. This module only exposes the discovery +
 * constraint helpers.
 */

import type {
	DiagramLayoutDefinition,
	DiagramLayoutNode,
	DiagramNode,
	DiagramPresLayoutVars,
} from '../model';
import {
	isMeaningfulAux,
	PRIMARY_ALG,
	STRUCTURAL_ARRANGEMENT_KINDS,
} from './smartart-layout-interpreter-arrangement-kind';
import type { ArrangementPlan } from './smartart-layout-interpreter-arrangement-kind';
import { resolveNonHierarchyChoose } from './smartart-layout-interpreter-choose-resolve';
import {
	distinctMappedSlotCount,
	hasRepeatedTemplateStructuralDescendant,
	hasStructuralDescendant,
	isContinuationForEach,
	isLayoutNodeOrDescendantOf,
	itemTemplateNodes,
	mapsSlots,
} from './smartart-layout-interpreter-composite-detect';
import type { RawXmlView } from './smartart-choose-xml';
import { chooseAlgorithm } from './smartart-layout-interpreter-choose-algorithm';
import { treeMaxDepth, walkWithTreeLocation } from './smartart-layout-interpreter-tree-location';

export {
	clampByRules,
	findConstraint,
	ratioConstraint,
} from './smartart-layout-interpreter-constraints';
export {
	detectPositionFamily,
	hasPositionGuard,
} from './smartart-layout-interpreter-position-family';
export {
	isMeaningfulAux,
	PRIMARY_ALG,
	STRUCTURAL_ARRANGEMENT_KINDS,
} from './smartart-layout-interpreter-arrangement-kind';
export type {
	ArrangementKind,
	ArrangementPlan,
} from './smartart-layout-interpreter-arrangement-kind';

/**
 * Determine which arrangement algorithm drives the diagram.
 *
 * Precedence (highest first):
 *   1. hierarchy - any `hierRoot`/`hierChild` (org-chart / tree) always wins.
 *   2. choose - a `dgm:choose` decidable from `nodeCount` selects its branch's
 *      structural algorithm instead of the blind first-found one (never a
 *      pos-guarded child - see `smartart-layout-interpreter-position-
 *      family.ts`). Undecidable chooses fall through, EXCEPT: (a) when the
 *      node also independently qualifies as its own genuine composite (see
 *      (3)) AND the result was found by tunnelling 2+ `dgm:layoutNode` levels
 *      into one of its own child slots - `tunnelsPastOwnCompositeSlot`
 *      (`smartart-layout-interpreter-choose-depth.ts`, corpus-measured,
 *      monotonic) - the node's own composite identity wins instead; (b) when
 *      the resolved branch's own subtree contains a REAL `hierChild`/
 *      `hierRoot` construct - `hasHierarchyDescendant` (`smartart-layout-
 *      interpreter-hierarchy-descendant.ts`, SESSION 24) - a shallow packing
 *      wrapper (e.g. a labelled-hierarchy's own `hierFlow`) must not claim
 *      the diagram away from the REAL nested hierarchy, found LATER in the
 *      same walk but with no chance to compete once `chosen` is already set.
 *   3. composite - a `composite` whose child slots carry positioning
 *      constraints (maps data points into fixed slots). A passive composite
 *      wrapper is skipped so its inner arrangement wins.
 *   4. structural - the first `lin`/`cycle`/`pyra`/`snake` in document order.
 *   5. conn/sp/tx - only when they are the dominant/only algorithm (no
 *      structural or slot-mapping composite present) and carry
 *      constraints/children.
 *
 * `nodeCount` (the flat data-point count) is optional; when omitted the choose
 * step is skipped and the blind first-alg behaviour is preserved. Returns
 * `undefined` when nothing is recognised, so the caller keeps the legacy
 * family approximation.
 *
 * `presLayoutVars`, when supplied, lets a `func="var"` `dgm:if` decide its
 * branch. Every `dgm:choose` visited also gets its declaring node's sibling
 * position/count/depth/tree-max-depth, so `"pos"`/`"revPos"`/`"posEven"`/
 * `"posOdd"`/`"depth"`/`"maxDepth"` are decidable here too, not just `"cnt"`/
 * `"var"`. `flatNodes`, when supplied, additionally lets a `func="cnt"`
 * `dgm:if` whose `@axis` needs real compound navigation decide too (ECMA-376
 * 21.4.7.5 - see `smartart-layout-interpreter-when.ts`'s `resolveAxisCount`).
 * Each omitted parameter keeps the coarser pre-existing fallback.
 *
 * ROUND 42: a `dgm:choose`-flattened branch reached through one of an
 * ALREADY-resolved `compositeSlot`'s own named `dgm:forEach` children never
 * sets `chosen` - see `isMappedSlotAlternative`'s own doc comment.
 */
export function discoverArrangement<R>(
	view: RawXmlView<R>,
	definition: DiagramLayoutDefinition<R>,
	nodeCount?: number,
	presLayoutVars?: DiagramPresLayoutVars,
	flatNodes?: DiagramNode[],
): ArrangementPlan<R> | undefined {
	let hierarchy: DiagramLayoutNode<R> | undefined;
	let chosen: ArrangementPlan<R> | undefined;
	let compositeSlot: DiagramLayoutNode<R> | undefined;
	let structural: ArrangementPlan<R> | undefined;
	let aux: ArrangementPlan<R> | undefined;
	const maxDepth = treeMaxDepth(definition.rootNode);
	const itemTemplates = new Set<DiagramLayoutNode<R>>();
	itemTemplateNodes(definition.rootNode, itemTemplates);
	// Whole subtrees a BLOCKED tunnelled choose result (`tunnelledPastOwnSlot`
	// below) was already found in - a SIBLING alternative slot must not
	// independently re-assert the same wrong pick later; see `smartart-
	// layout-interpreter-choose-depth.ts`'s own doc comment.
	const blockedSubtreeRoots: DiagramLayoutNode<R>[] = [];
	walkWithTreeLocation(definition.rootNode, (node, location) => {
		if (
			!hierarchy &&
			!chosen &&
			nodeCount !== undefined &&
			node.choose &&
			node.choose.length > 0 &&
			!isContinuationForEach(node) &&
			!blockedSubtreeRoots.some((root) => isLayoutNodeOrDescendantOf(root, node))
		) {
			const whenContext = {
				presLayoutVars,
				position: location.position,
				total: location.total,
				depth: location.depth,
				maxDepth,
				nodes: flatNodes,
			};
			// `chooseAlgorithm` keeps the winning branch's `dgm:param`s (see its doc comment).
			const resolvedAlg = chooseAlgorithm(view, node, nodeCount, whenContext);
			const type = resolvedAlg?.type;
			// A genuine org-chart layoutDef wraps its OWN root `hierChild`/
			// `hierRoot` algorithm in a `dgm:choose` - checked here too. Keeps the
			// ORIGINAL `node` fallback (not the param-carrying `withResolvedAlg`
			// below): hierarchy's own params resolve via `presLayoutVars`, and
			// hierarchy code elsewhere compares nodes by REFERENCE against the
			// original tree, which a `{...node}` copy would defeat.
			if (type === 'hierRoot' || type === 'hierChild') {
				hierarchy = node.children?.find((child) => child.algorithm?.type === type) ?? node;
			} else {
				// See `resolveNonHierarchyChoose`'s own doc comment (split out for
				// the file-size budget) for the full precedence this implements.
				const resolution = resolveNonHierarchyChoose(
					view,
					node,
					resolvedAlg,
					nodeCount,
					whenContext,
					itemTemplates,
					compositeSlot,
				);
				if (resolution.blockSubtree) {
					blockedSubtreeRoots.push(node);
				}
				if (resolution.chosen) {
					chosen = resolution.chosen;
				}
			}
		}
		const type = node.algorithm?.type;
		if (!type) {
			return;
		}
		if (type === 'hierRoot' || type === 'hierChild') {
			hierarchy ??= node;
			return;
		}
		// `type` is the file-supplied dgm:alg type; only own keys name a family.
		const kind = Object.hasOwn(PRIMARY_ALG, type) ? PRIMARY_ALG[type] : undefined;
		if (!kind) {
			return;
		}
		if (kind === 'composite') {
			// Round 31/32: exactly ONE structural descendant is usually a
			// passive shell (`hasStructuralDescendant`'s doc comment) - EXCEPT
			// a composite naming 2+ distinct slots (`distinctMappedSlotCount`)
			// whose descendant is a genuine repeated-per-point item template
			// (`hasRepeatedTemplateStructuralDescendant` - see both doc
			// comments in `smartart-layout-interpreter-composite-detect.ts`
			// for the `continuous-arrow-process`/`NumberedDotsVertical`
			// derivation and the 5-shapes-to-1 regression this scoping avoids).
			const multiSlot = distinctMappedSlotCount(node) >= 2;
			const repeatedTemplateDescendant = hasRepeatedTemplateStructuralDescendant(node);
			if (
				!compositeSlot &&
				!itemTemplates.has(node) &&
				(!hasStructuralDescendant(node) || (multiSlot && repeatedTemplateDescendant)) &&
				mapsSlots(node)
			) {
				compositeSlot = node;
				// A multi-slot descendant can independently hijack `chosen` (which
				// outranks `compositeSlot` below) via its OWN `.choose` at the TOP
				// block - block that subtree, ONLY for this NEW exception path
				// (round 31 item 1 measured a 24-fixture regression blocking the
				// pre-existing shell case unconditionally).
				if (multiSlot && repeatedTemplateDescendant) {
					blockedSubtreeRoots.push(node);
				}
			}
			return;
		}
		if (STRUCTURAL_ARRANGEMENT_KINDS.has(kind)) {
			if (!isContinuationForEach(node)) {
				structural ??= { kind, node };
			}
			return;
		}
		if (!aux && isMeaningfulAux(node)) {
			aux = { kind, node };
		}
	});
	if (hierarchy) {
		return { kind: 'hierarchy', node: hierarchy };
	}
	if (chosen) {
		return chosen;
	}
	if (compositeSlot) {
		return { kind: 'composite', node: compositeSlot };
	}
	return structural ?? aux;
}

// Arranger `dgm:param` readers + flow-direction resolution: moved to
// `smartart-layout-interpreter-flow-direction.ts` (line budget), re-exported
// so every existing import site is unaffected.
export {
	algorithmParam,
	type FlowDirection,
	itemNode,
	numericParam,
	resolveFlowDirection,
} from './smartart-layout-interpreter-flow-direction';
