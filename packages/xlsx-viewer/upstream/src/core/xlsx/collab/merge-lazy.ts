import type { SnapshotMergeResult } from '../../opc/merge-snapshots';

/**
 * Reconciles saved XLSX files by logical sheet/cell/style identity using a common Yjs baseline
 * (`./merge-snapshots`). The three-way merge code loads on first use, so a live session does not
 * download it.
 */
export async function mergeWorkbookSnapshots(
	base: Uint8Array,
	local: Uint8Array,
	remote: Uint8Array,
): Promise<SnapshotMergeResult> {
	return (await import('./merge-snapshots')).mergeWorkbookSnapshots(base, local, remote);
}
