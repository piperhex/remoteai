import type { Workbook, Worksheet } from '../model';
import { legacyFormControls } from '../read/form-button';
import { plainReference } from '../layout/ref-evaluator';
import { parseVmlAnchor } from '../read/form-control';
import type { SourceIndex } from '../read/package';
import type { LegacyPictures } from './objects';

/** Legacy drawing relationships also occur on sheets with notes. Only project
 * typed control properties. The original VML may refer to unrelated binary parts. */
export function loadBinaryButtons(
	workbook: Workbook,
	source: SourceIndex,
	drawings: ReadonlyMap<Worksheet, string>,
	max: number,
	warn: (message: string) => void,
	pictures?: Map<Worksheet, LegacyPictures>,
): void {
	const seen = new Set<string>();
	const project = workbook.vba?.trusted && !workbook.vba.suspicious;
	for (const [sheet, part] of drawings) {
		const xml = source.text(part);
		if (!xml || seen.has(part)) {
			if (project) workbook.requiresMacroCopy = true;
			warn(`A legacy drawing on "${sheet.name}" could not be converted.`);
			continue;
		}
		seen.add(part);
		const { controls, notes, incomplete, pictures: previews } = legacyFormControls(xml, max);
		notes.attach(sheet.comments);
		let skipped = incomplete;
		const index = workbook.sheets.indexOf(sheet);
		for (const button of controls) {
			const anchor = parseVmlAnchor(button.anchor);
			if (!anchor) {
				skipped = true;
				continue;
			}
			const assignment = project && button.assignment;
			if (button.assignment !== undefined && !assignment) skipped = true;
			const state = button.state;
			for (const key of ['linkedCell', 'listRange'] as const) {
				const raw = state[key];
				if (!raw) continue;
				const local = raw.replace(/^=/, '');
				const ref = plainReference(workbook, local, index);
				if (
					ref &&
					(key === 'listRange' ||
						(ref.range.start.row === ref.range.end.row &&
							ref.range.start.col === ref.range.end.col))
				)
					state[key] = local;
				else {
					delete state[key];
					skipped = true;
				}
			}
			sheet.drawings.push({
				kind: 'formControl',
				...state,
				vmlOnly: true,
				sourceXml: '',
				shapeId: button.id,
				anchor,
				caption: button.caption,
				...(assignment ? { assignedMacro: assignment } : {}),
				...(button.noPrint ? { printObject: false } : {}),
			});
		}
		if (previews.size) pictures?.set(sheet, { part, previews, complete: !skipped });
		if (skipped) {
			workbook.requiresMacroCopy = true;
			warn(
				`Some form controls, links or macro assignments on "${sheet.name}" could not be converted. Keep the original .xlsb file.`,
			);
		}
	}
}
