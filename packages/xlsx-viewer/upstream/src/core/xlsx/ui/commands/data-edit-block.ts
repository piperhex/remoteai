// Why Edit Links and Queries & Connections may not change the workbook right now. Links and
// connections are not part of the shared model (and Break Link renumbers `[n]` in every
// formula), so they stay read-only in a shared workbook as well as in a read-only one.
import type { EditorContext } from '../context';

/** English reason the workbook cannot be changed here, or undefined when it can. */
export function dataEditBlock(ctx: EditorContext): string | undefined {
	if (ctx.readOnly()) return 'This workbook is read only.';
	if (ctx.isCollaborating?.() || ctx.collaborationActive?.())
		return 'Links and connections cannot be changed while the workbook is shared.';
	return undefined;
}

/** A link target or connection source as shown: credentials in a URL are removed. */
export function displayAddress(address: string): string {
	return address.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, '$1');
}
