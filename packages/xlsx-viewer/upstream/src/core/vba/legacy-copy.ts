import {
	buildCompoundFile,
	listCompoundFile,
	type CompoundFileNode,
} from '@christophervr/ole2/ole2-tree-write';
import { readVbaProject } from '@christophervr/ole2/vba';
import { sameBytes } from '../opc/diff-packages';
import { DEFAULT_VBA_MODEL_LIMITS } from './limits';
import type { VbaProjectModel } from './project';

const key = (path: readonly string[]) => JSON.stringify(path.map((name) => name.toUpperCase()));

function refuse(): never {
	throw new Error('This project cannot be written to the original Office 97-2003 storage.');
}

/** Only the project streams owned by the VBA codec may disappear or change.
 * Keep the exact metadata of the original storage and its unrelated children,
 * especially designer storage, even when rebuilding all the module streams. */
function splice(
	nodes: readonly CompoundFileNode[],
	original: Uint8Array,
	edited: Uint8Array,
	rootName: string,
): CompoundFileNode[] {
	const limits = DEFAULT_VBA_MODEL_LIMITS;
	if (edited.length > limits.maxProjectBytes) refuse();
	const before = readVbaProject(original, { limits });
	const after = readVbaProject(edited, { limits });
	const documents = (project: typeof before) =>
		project.modules
			.filter((module) => module.kind === 'document')
			.map((module) => [module.name, module.streamName, module.documentTypeLibVersion]);
	if (
		before.protection.locked ||
		after.protection.locked ||
		!after.report?.hasVbaProjectStream ||
		after.report.diagnostics.length ||
		JSON.stringify(documents(before)) !== JSON.stringify(documents(after))
	)
		refuse();
	const writable = new Set([
		key(['PROJECT']),
		key(['PROJECTwm']),
		key(['VBA', 'dir']),
		key(['VBA', '_VBA_PROJECT']),
		...before.modules.map((module) => key(['VBA', module.streamName])),
	]);
	const roots = nodes.filter(
		({ path }) => path.length === 1 && path[0]?.toUpperCase() === rootName,
	);
	const root = roots[0];
	if (!root || root.data || roots.length !== 1) refuse();
	const replacements = new Map<string, CompoundFileNode>();
	for (const node of listCompoundFile(edited, { strict: true }).nodes) {
		const id = key(node.path);
		if (replacements.has(id)) refuse();
		replacements.set(id, node);
	}
	const output: CompoundFileNode[] = [];
	for (const node of nodes) {
		if (node.path.length < 2 || node.path[0]?.toUpperCase() !== rootName) {
			output.push(node);
			continue;
		}
		const path = node.path.slice(1);
		const id = key(path);
		const replacement = replacements.get(id);
		replacements.delete(id);
		const cache =
			path.length === 2 && path[0]?.toUpperCase() === 'VBA' && /^__SRP_/i.test(path[1]!);
		if (node.data && (writable.has(id) || cache)) {
			if (!replacement) continue;
			if (!replacement.data) refuse();
			output.push({ ...node, path: [...root.path, ...replacement.path], data: replacement.data });
			continue;
		}
		if (
			!replacement ||
			!!node.data !== !!replacement.data ||
			(node.data && !sameBytes(node.data, replacement.data!))
		)
			refuse();
		output.push(node);
	}
	for (const node of replacements.values())
		output.push({ ...node, path: [...root.path, ...node.path] });
	return output;
}

/** Replace a single existing, unsigned project inside a retained binary
 * copy. The host must first exclude its own signature and binding records. */
export function replaceLegacyProject(
	copy: Uint8Array,
	original: Uint8Array,
	project: VbaProjectModel,
	host: 'excel' | 'word',
): Uint8Array {
	const edited = project.binaryProjectReplacement(host, original);
	if (!project.changed || sameBytes(original, edited)) return copy;
	const { nodes, options } = listCompoundFile(copy, { strict: true });
	if (nodes.some((node) => /^_(?:xml)?signatures$/i.test(node.path[0] ?? ''))) refuse();
	const root = host === 'excel' ? '_VBA_PROJECT_CUR' : 'MACROS';
	const next = splice(nodes, original, edited, root);
	return buildCompoundFile(next, options);
}
