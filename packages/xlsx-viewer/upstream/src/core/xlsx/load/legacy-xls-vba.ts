import { readCompoundFileStream } from '@christophervr/ole2/ole2-stream-edit';
import { isSupportedBiff8Workbook, WORKSHEET_DT } from '@christophervr/ole2/legacy-excel-biff8';
import { parseGlobals, RT } from '@christophervr/ole2/legacy-excel-workbook-globals';
import {
	ByteReader,
	readXlsRecords,
	type XlsRecord,
} from '@christophervr/ole2/legacy-excel-workbook-records';
import { legacyVbaProject } from '../../vba/legacy';
import { canReplaceLegacyExcelProject } from '../../vba/legacy-preservation';
import { rememberProjectSheets } from '../document-modules';
import type { Workbook } from '../model';
import { projectWorkbookVba } from '../xlsb/vba';

/** [MS-XLS] 2.4.51. Ask ole2 for the CodeName of each top-level object.
 * A chart embedded in a worksheet has its own substream and cannot supply the host name. */
function hostNames(records: readonly XlsRecord[]) {
	const hosts = new Map<number, string | undefined>();
	let depth = 0;
	let offset = 0;
	let declared = false;
	for (const record of records) {
		if (record.opcode === RT.BOF) {
			if (depth++ === 0) {
				offset = record.offset;
				if (offset && new ByteReader(record.data, 2).u16() !== WORKSHEET_DT) return;
				hosts.set(offset, undefined);
			}
		} else if (record.opcode === RT.EOF) {
			if (--depth < 0) return;
		} else if (depth === 1 && record.opcode === RT.OBPROJ) {
			if (offset || declared) return;
			declared = true;
		} else if (depth === 1 && record.opcode === 442) {
			if (hosts.get(offset) !== undefined || record.continues.length || record.data.length > 65)
				return;
			const reader = new ByteReader(record.data);
			const name = reader.xlString();
			if (
				reader.pos !== record.data.length ||
				!name ||
				name.length > 31 ||
				new ByteReader(record.data).u16() !== name.length
			)
				return;
			hosts.set(offset, name);
		}
	}
	if (!depth && declared && hosts.has(0)) return hosts;
}

/** The directory is in tab order. Its offsets, rather than the physical order of the
 * substreams or the order of the VBA modules, identify each worksheet. */
function worksheetNames(
	book: Workbook,
	stream: Uint8Array,
	project: NonNullable<ReturnType<typeof legacyVbaProject>>,
): string[] | undefined {
	const records = readXlsRecords(stream);
	const hosts = hostNames(records);
	if (!hosts || hosts.size !== book.sheets.length + 1) return;
	const workbookName = hosts.get(0);
	if (workbookName && workbookName.toLowerCase() !== project.codeName.toLowerCase()) return;
	const directory = parseGlobals(records).sheets;
	if (directory.length !== book.sheets.length || directory.length !== project.worksheets.length)
		return;
	const modules = new Map(project.worksheets.map((name) => [name.toLowerCase(), name]));
	const names: string[] = [];
	for (const [tab, entry] of directory.entries()) {
		if (
			entry.kind !== 'worksheet' ||
			!entry.offset ||
			!hosts.has(entry.offset) ||
			entry.name !== book.sheets[tab]?.name
		)
			return;
		const code =
			hosts.get(entry.offset) ?? (directory.length === 1 ? project.worksheets[0] : undefined);
		const name = code && modules.get(code.toLowerCase());
		if (!name) return;
		hosts.delete(entry.offset);
		modules.delete(name.toLowerCase());
		names.push(name);
	}
	if (!modules.size && hosts.size === 1) return names;
}

/** The outer CFB can contain an unrelated or embedded project. Ask ole2 about the
 * Workbook stream alone to require the BIFF declaration before accepting any VBA. */
export async function importLegacyWorkbookIdentity(
	book: Workbook,
	input: Uint8Array,
	includeProject: boolean,
): Promise<boolean> {
	try {
		const stream = readCompoundFileStream(input, ['Workbook']);
		if (!stream || !isSupportedBiff8Workbook(stream)) return false;
		// Excel 97–2007 Binary File Format, ADDIN (87h): an empty record
		// immediately after the globals BOF. No worksheet or embedded object
		// can declare the host an add-in, and the marker grants no VBA trust.
		const [first, marker] = readXlsRecords(stream, 0, Math.min(stream.length, 128));
		if (first?.opcode === RT.BOF && !first.continues.length && marker) {
			if (marker.opcode !== 0x87) book.legacyAddin = false;
			else if (!marker.data.length && !marker.continues.length) book.legacyAddin = true;
		}
		if (!includeProject) return false;
		const project = legacyVbaProject(input, 'excel');
		if (!project) return false;
		const names = worksheetNames(book, stream, project);
		if (!names) return false;
		await projectWorkbookVba(book, project.bytes, project.codeName);
		book.codeName = project.codeName;
		for (const [tab, name] of names.entries()) book.sheets[tab]!.codeName = name;
		rememberProjectSheets(book);
		if (!project.locked && canReplaceLegacyExcelProject(input)) book.legacyVbaCopy = true;
		return true;
	} catch {
		// An unreadable project does not make the sheet preview unavailable.
		return false;
	}
}
