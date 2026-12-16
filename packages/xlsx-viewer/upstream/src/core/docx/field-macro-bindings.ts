import type { LiteElement } from '../xml/lite-node';
import { NS } from '../xml/namespaces';
import { rewriteXmlValues, type ReplaceXmlValue } from '../xml/rewrite-values';
import { normalizeNamespaceUri } from '../xml/strict-namespace-map';
import { macroButton } from './macro-button';

type Rename = (name: string) => string | undefined;
interface Instruction {
	pieces: { node: LiteElement; text: string }[];
	result: boolean;
	ambiguous: boolean;
}

const word = (node: LiteElement) =>
	node.namespaceURI === NS.w || normalizeNamespaceUri(node.namespaceURI ?? '') === NS.w;
const containers = new Set(['footnote', 'endnote', 'txbxContent', 'fldSimple']);
const revisions = new Set(['ins', 'del', 'moveFrom', 'moveTo']);

/** Each note and text box is a separate story. Also isolate the two
 * versions of a drawing inside markup compatibility choices. */
function story(node: LiteElement) {
	let parent = node.parentNode;
	while (parent) {
		if (
			(containers.has(parent.localName) && word(parent)) ||
			(parent.namespaceURI === NS.mc &&
				(parent.localName === 'Choice' || parent.localName === 'Fallback'))
		)
			return parent;
		node = parent;
		parent = parent.parentNode;
	}
	return node;
}

/** Keep the name in its existing runs where possible. If it grows, put
 * the extra characters in the last piece. Never move the label between runs. */
function rewriteButton(field: Instruction, rename: Rename, replace: ReplaceXmlValue) {
	if (field.ambiguous) return;
	const code = field.pieces.map((part) => part.text).join('');
	const button = macroButton(code);
	if (!button) return;
	const next = rename(button.name);
	if (!next || next === button.name) return;
	let offset = 0;
	let consumed = 0;
	for (const { node, text } of field.pieces) {
		const left = Math.max(0, button.from - offset);
		const right = Math.min(text.length, button.to - offset);
		offset += text.length;
		if (left >= right) continue;
		let end = offset >= button.to ? next.length : Math.min(next.length, consumed + right - left);
		if (end < next.length && /[\uDC00-\uDFFF]/u.test(next[end]!)) end--;
		replace(node, text.slice(0, left) + next.slice(consumed, end) + text.slice(right));
		consumed = end;
	}
}

/** Only a complete, literal local assignment can follow a module rename.
 * Nested instructions are dynamic, and deleted code belongs to revision history. */
export function editWordFieldBindings(xml: string, root: string, rename: Rename) {
	if (!['entryMacro', 'exitMacro', 'fldSimple', 'instrText'].some((name) => xml.includes(name)))
		return;
	const stacks = new WeakMap<LiteElement, Instruction[]>();
	return rewriteXmlValues(xml, 'Word fields', (node, replace) => {
		if (!node.parentNode && (!word(node) || node.localName !== root))
			throw new Error('The Word story has an unexpected root.');
		const name = node.localName;
		if (!word(node)) return;
		const attribute = (local: string) => node.attributes.getNamedItemNS(node.namespaceURI, local);
		if (
			(name === 'entryMacro' || name === 'exitMacro') &&
			node.parentNode?.localName === 'ffData' &&
			word(node.parentNode)
		) {
			const attr = attribute('val');
			const next = attr && rename(attr.value);
			if (attr && next) replace(attr, next);
			return;
		}
		if (
			name !== 'fldChar' &&
			name !== 'instrText' &&
			name !== 'fldSimple' &&
			name !== 'delInstrText' &&
			!revisions.has(name) &&
			name !== 'tab' &&
			name !== 'br' &&
			name !== 'cr'
		)
			return;
		const scope = story(node);
		let stack = stacks.get(scope);
		if (!stack) {
			stack = [];
			stacks.set(scope, stack);
		}
		const open = stack.at(-1);
		if (revisions.has(name) || name === 'delInstrText') {
			if (open && !open.result) open.ambiguous = true;
			return false;
		}
		if (name === 'fldSimple') {
			if (open && !open.result) open.ambiguous = true;
			const attr = attribute('instr');
			const button = attr && macroButton(attr.value);
			if (!attr || !button) return;
			const next = rename(button.name);
			if (next)
				replace(attr, attr.value.slice(0, button.from) + next + attr.value.slice(button.to));
			return;
		}
		if (node.parentNode?.localName !== 'r' || !word(node.parentNode)) return;
		if (name === 'fldChar') {
			const marker = attribute('fldCharType')?.value;
			if (marker === 'begin') {
				if (open && !open.result) open.ambiguous = true;
				stack.push({ pieces: [], result: false, ambiguous: false });
			} else if (open && marker === 'separate') open.result = true;
			else if (open && marker === 'end') {
				stack.pop();
				rewriteButton(open, rename, replace);
			}
		} else if (open && !open.result) {
			open.pieces.push({ node, text: name === 'instrText' ? node.textContent : ' ' });
		}
	});
}
