// [MS-XLSB] 2.1.7.24. Convert the stored connection definition only. Neither
// the command text nor the connection string is evaluated during conversion.
import { NS } from '../../xml/index';
import { MAX_CONNECTIONS } from '../links/connections-read';
import { XML_HEADER, attrs, xstring } from '../write/xml-out';
import { RT } from './ids';
import { fileSource } from './connection-sources';
import { Cursor, readRecords, XlsbError } from './records';

const credentials = ['integrated', 'none', 'stored'];

function header(cursor: Cursor) {
	const refreshedVersion = cursor.u8();
	const minRefreshableVersion = cursor.u8();
	const savePassword = cursor.u8();
	cursor.skip(1);
	const interval = cursor.u16();
	const flags = cursor.u16();
	const strings = cursor.u16();
	const type = cursor.u32();
	const reconnectionMethod = cursor.u32();
	const id = cursor.u32();
	const method = credentials[cursor.u8()];
	if (!id || !method || savePassword > 1 || reconnectionMethod < 1 || reconnectionMethod > 3)
		return;
	const sourceFile = strings & 1 ? cursor.wide() : undefined;
	const odcFile = strings & 2 ? cursor.wide() : undefined;
	const description = strings & 4 ? cursor.wide() : undefined;
	const name = cursor.wide();
	const singleSignOnId = strings & 16 ? cursor.wide() : undefined;
	if (cursor.remaining || !name || name.length > 255) return;
	const attributes = attrs({
		id,
		name: xstring(name),
		type,
		description: xstring(description),
		odcFile: xstring(odcFile),
		sourceFile: xstring(sourceFile),
		refreshedVersion,
		minRefreshableVersion,
		interval: interval || undefined,
		savePassword: !!savePassword,
		reconnectionMethod,
		credentials: method,
		singleSignOnId: xstring(singleSignOnId),
		keepAlive: !!(flags & 1),
		new: !!(flags & 2),
		deleted: !!(flags & 4),
		onlyUseConnectionFile: !!(flags & 8),
		background: !!(flags & 16),
		refreshOnLoad: !!(flags & 32),
		saveData: !!(flags & 64),
	});
	return { attributes, id, name, type };
}

function database(cursor: Cursor) {
	const commandType = cursor.u32();
	const flags = cursor.u8();
	const connection = cursor.wide();
	const command = flags & 2 ? cursor.wide() : undefined;
	const serverCommand = flags & 1 ? cursor.wide() : undefined;
	if (!connection || cursor.remaining || commandType > 5) return;
	return `<dbPr${attrs({
		commandType,
		connection: xstring(connection),
		command: xstring(command),
		serverCommand: xstring(serverCommand),
	})}/>`;
}

/** Reject a partial definition (e.g. parameters without their bindings). A
 * query using a skipped connection must never fall back to another id. */
export function readBinaryConnections(bytes: Uint8Array, path: string, max: number) {
	const records = readRecords(bytes, path, max);
	if (records[0]?.type !== RT.beginExtConnections || records.at(-1)?.type !== RT.endExtConnections)
		return;
	const ids = new Set<number>();
	const names = new Set<string>();
	const accepted = new Set<number>();
	let body = '';
	let extra = false;
	let current: ReturnType<typeof header>;
	let properties: string | undefined;
	let open = false;
	let depth = 0;
	for (let i = 1; i < records.length - 1; i++) {
		const { type, data } = records[i]!;
		if (type === RT.frtBegin) {
			extra = true;
			depth++;
			continue;
		}
		if (type === RT.frtEnd) {
			if (!depth) return;
			depth--;
			continue;
		}
		if (depth) continue;
		if (type === RT.beginExtConnection) {
			if (open || ids.size >= MAX_CONNECTIONS) return;
			open = true;
			current = header(new Cursor(data, path));
			if (!current || ids.has(current.id) || names.has(current.name.toLowerCase())) return;
			ids.add(current.id);
			names.add(current.name.toLowerCase());
			properties = undefined;
			continue;
		}
		if (!open) return;
		if (type === RT.endExtConnection) {
			if (current && properties && !data.length) {
				accepted.add(current.id);
				body += `<connection${current.attributes}>${properties}</connection>`;
			} else extra = true;
			open = false;
			continue;
		}
		if (!current) continue;
		if (
			!properties &&
			((type === RT.beginEcText && current.type === 6) ||
				(type === RT.beginEcWeb && current.type === 4))
		) {
			const file = fileSource(records, i, path, type === RT.beginEcText);
			if (file) {
				properties = file.xml;
				i = file.last;
				continue;
			}
		}
		if (
			type === RT.beginEcDbProps &&
			!properties &&
			(current.type === 1 || current.type === 5) &&
			records[i + 1]?.type === RT.endEcDbProps &&
			!records[i + 1]!.data.length
		) {
			try {
				properties = database(new Cursor(data, path));
			} catch (error) {
				if (!(error instanceof XlsbError)) throw error;
			}
			i++;
			if (properties) continue;
		}
		current = undefined;
	}
	if (open || depth || !accepted.size) return;
	return {
		ids: accepted,
		extra,
		xml: `${XML_HEADER}<connections xmlns="${NS.x}">${body}</connections>`,
	};
}
