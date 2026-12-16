import { readVbaProject, VBA_DOCUMENT_BASES, writeVbaProject } from '@christophervr/ole2/vba';
import { DEFAULT_VBA_MODEL_LIMITS } from './limits';
import { checkVbaModuleName } from './names';
import { splitVbaModuleSource } from './source';

/**
 * Move a declared legacy project into its own CFB using ole2's unchanged-storage writer.
 * Never re-create modules from text. In particular, designer streams must travel with them.
 * Only root-level host storages qualify, never projects inside an embedded object.
 */
export function legacyVbaProject(input: Uint8Array, host: 'word' | 'excel') {
	const limits = DEFAULT_VBA_MODEL_LIMITS;
	const project = readVbaProject(input, {
		storagePath: [host === 'word' ? 'Macros' : '_VBA_PROJECT_CUR'],
		limits,
	});
	if (!project.report?.hasVbaProjectStream || project.report.diagnostics.length) return undefined;
	const expected =
		host === 'word' ? VBA_DOCUMENT_BASES.wordDocument : VBA_DOCUMENT_BASES.excelWorkbook;
	const names = new Set<string>();
	const worksheets: string[] = [];
	let codeName: string | undefined;
	let total = 0;
	for (const module of project.modules) {
		total += module.source.length;
		if (module.source.length > limits.maxModuleChars || total > limits.maxTotalChars)
			return undefined;
		const key = module.name.toLowerCase();
		if (checkVbaModuleName(module.name) || names.has(key)) return undefined;
		names.add(key);
		if (module.kind !== 'document') continue;
		const { attributes } = splitVbaModuleSource(module.source);
		const bases = attributes.filter((attr) => attr.name.toLowerCase() === 'vb_base');
		const identities = attributes.filter((attr) => attr.name.toLowerCase() === 'vb_name');
		if (bases.length !== 1 || identities.length !== 1 || identities[0]?.value.toLowerCase() !== key)
			return undefined;
		const base = bases[0]?.value.toLowerCase();
		if (base === expected.toLowerCase() && !codeName) codeName = module.name;
		else if (host === 'excel' && base === VBA_DOCUMENT_BASES.excelWorksheet.toLowerCase())
			worksheets.push(module.name);
		else return undefined;
	}
	if (!codeName) return undefined;
	const bytes = writeVbaProject(project, { reuseOriginal: true });
	if (bytes.length > limits.maxProjectBytes) return undefined;
	return { bytes, codeName, worksheets, locked: project.protection.locked };
}
