/** Root relationships and XML namespaces for the two RibbonX schemas. */
export const RIBBONS: ReadonlyMap<string, string> = new Map([
	[
		'http://schemas.microsoft.com/office/2006/relationships/ui/extensibility',
		'http://schemas.microsoft.com/office/2006/01/customui',
	],
	[
		'http://schemas.microsoft.com/office/2007/relationships/ui/extensibility',
		'http://schemas.microsoft.com/office/2009/07/customui',
	],
]);

/** Word's main part owns the shortcut table, which may own a toolbar.
 * Excel links an attached toolbar from the workbook itself. */
export const WORD_SHORTCUTS =
	'http://schemas.microsoft.com/office/2006/relationships/keyMapCustomizations';
export const ATTACHED_TOOLBARS =
	'http://schemas.microsoft.com/office/2006/relationships/attachedToolbars';
