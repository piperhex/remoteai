import type JSZip from 'jszip';
import { CATALOG, LIBRARY, groupBasicModules, readBasicLibraries } from '../../vba/basic-library';
import { BASIC_SCRIPT_NS } from '../../vba/basic-source';
import { DEFAULT_VBA_MODEL_LIMITS as limits } from '../../vba/limits';
import { esc } from './odf';
import { openOdsPackage } from './read';
import type { SaveOdsOptions } from './write';

type Selection = NonNullable<SaveOdsOptions['basicModules']>;
const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';

/** Rebuild only local library records and escaped text. Never transplant package XML. */
export async function writeBasicModules(
	output: JSZip,
	date: Date,
	selection: Selection,
): Promise<string> {
	const groups = groupBasicModules(selection.modules);
	const { zip, type } = await openOdsPackage(selection.source, {});
	const libraries = await readBasicLibraries(zip, type, groups);
	const files: string[] = [];
	const encoder = new TextEncoder();
	let bytes = 0;
	const write = (path: string, xml: string) => {
		const data = encoder.encode(XML + xml);
		bytes += data.length;
		if (data.length > limits.maxStreamBytes || bytes > limits.maxTotalBytes)
			throw new Error('Saved Basic package parts exceed their size limit.');
		output.file(path, data, { date, createFolders: false });
		files.push(
			'<manifest:file-entry manifest:full-path="' + path + '" manifest:media-type="text/xml"/>',
		);
	};
	const catalog: string[] = [];
	for (const [library, modules] of libraries) {
		const folder = 'Basic/' + library + '/';
		const list = folder + 'script-lb.xml';
		const items: string[] = [];
		for (const [name, text] of modules) {
			const path = folder + name + '.xml';
			const escaped = esc(text).replaceAll('\r', '&#13;');
			write(
				path,
				'<script:module xmlns:script="' +
					BASIC_SCRIPT_NS +
					'" script:name="' +
					name +
					'" script:language="StarBasic">' +
					escaped +
					'</script:module>',
			);
			items.push('<library:element library:name="' + name + '"/>');
		}
		write(
			list,
			'<library:library xmlns:library="' +
				LIBRARY +
				'" library:name="' +
				library +
				'" library:readonly="false" library:passwordprotected="false">' +
				items.join('') +
				'</library:library>',
		);
		catalog.push('<library:library library:name="' + library + '" library:link="false"/>');
	}
	write(
		CATALOG,
		'<library:libraries xmlns:library="' +
			LIBRARY +
			'">' +
			catalog.join('') +
			'</library:libraries>',
	);
	return files.join('');
}
