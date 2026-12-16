// Data > Queries & Connections: external workbook links (`xl/externalLinks/*`) and data
// connections (`xl/connections.xml`) as the Edit Links dialog and the connections pane work on them.
import type { CellValue } from './model';

/** The cached cells of one sheet of a linked workbook, keyed `row:col` (zero based). */
export interface ExternalSheetCache {
	/** No sheet data was supplied. Distinct from a cache of known empty cells. */
	uncached?: true;
	/** The sheet could not be read the last time the link was updated (`refreshError`). */
	refreshError?: boolean;
	cells: ReadonlyMap<string, CellValue>;
}

export type ExternalLinkKind = 'workbook' | 'ole' | 'dde' | 'unknown';

/** A name as cached in an externalBook. Sheet scope is independent of the target range. */
export interface ExternalDefinedName {
	name: string;
	sheetId?: number;
	refersTo?: string;
	/** Only the refersTo attribute of this existing name needs to be patched. */
	changed?: true;
}

/**
 * One external link (`<externalReference>`). The position in {@link DataLinks.externalLinks} plus
 * one is the index formulas write as `[1]Sheet1!A1`. Entries are replaced, never mutated, so the
 * edit history can hold the prior object.
 */
export interface ExternalLink {
	/** The package part this link was read from; stable across edits and absent for none. */
	part: string;
	kind: ExternalLinkKind;
	/** The linked file or address as stored (a path, `file:///` address or URL); empty for DDE/OLE. */
	target: string;
	/** Sheet names of the linked workbook, in the order `sheetData sheetId` indexes them. */
	sheetNames: readonly string[];
	definedNames?: readonly ExternalDefinedName[];
	/** Cached cells, one entry per sheet name (an empty one when nothing was cached). */
	sheets: readonly ExternalSheetCache[];
	/** The target was changed by Change Source: the part's relationships are rewritten. */
	targetChanged?: true;
	/** The cached values were changed by Update Values: the part's `sheetDataSet` is rewritten. */
	cacheChanged?: true;
	/** When the cached values were last refreshed in this session (milliseconds since the epoch). */
	updatedAt?: number;
}

/** What the workbook's startup prompt does about links (`workbookPr updateLinks`). */
export type UpdateLinksPrompt = 'userSet' | 'never' | 'always';

export interface DataLinks {
	/** Every link, in the order formulas index them (`[1]` is the first entry). */
	externalLinks: readonly ExternalLink[];
	/** Parts of removed links, so the save leaves them out. */
	removedParts: readonly string[];
	startupPrompt?: UpdateLinksPrompt;
}

/** The kinds of data connection `connection type` can name (ECMA-376 `CT_Connection`). */
export type ConnectionKind =
	| 'odbc'
	| 'dao'
	| 'web'
	| 'oledb'
	| 'text'
	| 'ado'
	| 'dsp'
	| 'database'
	| 'unknown';

/** A data connection the connections part lists. Replaced, never mutated. */
export interface DataConnection {
	id: number;
	name: string;
	description?: string;
	kind: ConnectionKind;
	/** The raw `type` code. */
	type: number;
	/** Power Query connection (`Provider=Microsoft.Mashup.OleDb.1`): its queries run only in Excel. */
	powerQuery?: boolean;
	/** `Location` of the Power Query connection, the query name. */
	queryName?: string;
	/** Source file of a text connection, or the data source of a database connection. */
	source?: string;
	refreshOnLoad: boolean;
	/** Minutes between refreshes (`interval`); absent means never. */
	interval?: number;
	/** Refresh in the background (`background`). */
	background: boolean;
	/** Excel marked the connection deleted although a query table still uses it. */
	deleted?: boolean;
	/** The connection was edited: the connection element is rewritten on save. */
	changed?: true;
	/** Only explicitly changed refresh attributes propagate to individual query tables. */
	editedFields?: readonly (
		| 'name'
		| 'description'
		| 'interval'
		| 'refreshOnLoad'
		| 'background'
		| 'deleted'
	)[];
	/** Names of the query tables and tables that use this connection. */
	queryTables: readonly string[];
	/** A PivotTable cache, table, XML map or the data model requires this connection. */
	usedElsewhere?: boolean;
}

export interface DataConnections {
	connections: readonly DataConnection[];
	/** Ids of connections removed in this session, so the save drops their elements. */
	removedIds: readonly number[];
}
