import { EMU_PER_PIXEL, EMU_PER_POINT } from '../../units/constants';
import { NS } from '../../xml/index';
import { anchorToPixelBox } from '../layout/anchors';
import { createGridMetrics } from '../layout/metrics';
import type { FormControlObject, Worksheet } from '../model';
import { buttonAssignment, VML_CONTROL_TYPES } from '../read/form-button';
import { controlValues, vmlAnchorText } from './form-control-anchor';
import type { VmlIdAllocator } from './vml-ids';
import { escapeText } from './xml-out';

const points = (px: number) => `${(px * EMU_PER_PIXEL) / EMU_PER_POINT}pt`;

/** A converted binary sheet or copied sheet has no VML part to carry. Write
 * standalone form controls, sharing the drawing's id space with cell notes. */
export function newButtonDrawing(
	sheet: Worksheet,
	buttons: FormControlObject[],
	allocator: VmlIdAllocator,
	preferred: number,
): string | undefined {
	if (!buttons.length) return undefined;
	const grid = createGridMetrics(sheet, { zoom: 100 });
	const { ids, blocks } = allocator.allocate(buttons.length, preferred);
	const shapes = buttons.map((button, i) => {
		if (button.controlType === 'other' || button.activeX)
			throw new Error('An unsupported control needs its original drawing.');
		const type = VML_CONTROL_TYPES[button.controlType];
		const isButton = button.controlType === 'button';
		const { x, y, w, h } = anchorToPixelBox(sheet, button.anchor, grid);
		const style = `position:absolute;margin-left:${points(x)};margin-top:${points(y)};width:${points(w)};height:${points(h)};z-index:${i + 1}`;
		const macro = button.assignedMacro && buttonAssignment(button.assignedMacro);
		const caption = escapeText(button.caption ?? button.name ?? '');
		const print = button.printObject === false ? '<x:PrintObject>False</x:PrintObject>' : '';
		const formula = macro ? `<x:FmlaMacro>[0]!${escapeText(macro)}</x:FmlaMacro>` : '';
		const face = isButton ? ' o:button="t" fillcolor="buttonFace [67]"' : ' filled="f" stroked="f"';
		const fill = isButton ? '<v:fill color2="buttonFace [67]" o:detectmouseclick="t"/>' : '';
		const align = isButton
			? '<x:TextHAlign>Center</x:TextHAlign><x:TextVAlign>Center</x:TextVAlign>'
			: '';
		const values = [...controlValues(button)]
			.map(([name, value]) => `<x:${name}>${escapeText(value)}</x:${name}>`)
			.join('');
		return (
			`<v:shape id="_x0000_s${ids[i]}" type="#_x0000_t201" style="${style}"${face} o:insetmode="auto">` +
			`${fill}<o:lock v:ext="edit" rotation="t"/>` +
			`<v:textbox style="mso-direction-alt:auto"><div style="text-align:${isButton ? 'center' : 'left'}">${caption}</div></v:textbox>` +
			`<x:ClientData ObjectType="${type}"><x:Anchor>${vmlAnchorText(button.anchor)}</x:Anchor>${print}` +
			`<x:AutoFill>False</x:AutoFill>${formula}${align}${values}</x:ClientData></v:shape>`
		);
	});
	return (
		`<xml xmlns:v="${NS.v}" xmlns:o="${NS.o}" xmlns:x="${NS.xv}">` +
		`<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${blocks.join(',')}"/></o:shapelayout>` +
		'<v:shapetype id="_x0000_t201" coordsize="21600,21600" o:spt="201" path="m,l,21600r21600,l21600,xe">' +
		'<v:stroke joinstyle="miter"/><v:path shadowok="f" o:extrusionok="f" strokeok="f" fillok="f" o:connecttype="rect"/>' +
		'<o:lock v:ext="edit" shapetype="t"/></v:shapetype>' +
		shapes.join('') +
		'</xml>'
	);
}
