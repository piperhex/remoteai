import { drawingEffectXml, drawingEffectsXml } from './drawing-effects';
import type { DrawingEffect, DrawingEffectList, DrawingOuterShadow } from './effect-model';
import type { DrawingFill, DrawingLine } from './types';
import { drawingFillXml } from './write-fill';
import { drawingLineXml } from './write-line';
import type { DrawingTextScene3D, DrawingTextShape3D } from './text-3d-model';
import { writeDrawingTextScene3D, writeDrawingTextShape3D } from './write-text-3d';
import { NS, buildXml, elements, first, parseXml, type XmlElement } from '../xml/index';

import { escapeAttr } from '../xml/lite-node';

const geometry = ['prstGeom', 'custGeom'];
const fills = ['noFill', 'solidFill', 'gradFill', 'pattFill', 'blipFill', 'grpFill'];
const effects = ['effectLst', 'effectDag'];
const order = ['xfrm', ...geometry, ...fills, 'ln', ...effects, 'scene3d', 'sp3d', 'extLst'];
const effectOrder = [
	'blur',
	'fillOverlay',
	'glow',
	'innerShdw',
	'outerShdw',
	'prstShdw',
	'reflection',
	'softEdge',
];

export interface DrawingFrameProperties {
	geometry?: string;
	adjustments?: Readonly<Record<string, number>>;
	fill?: DrawingFill | null;
	line?: DrawingLine | null;
	effects?: DrawingEffectList | null;
	shadow?: DrawingOuterShadow | null;
	/** Single effects set (or cleared, null) in the existing list, keeping the others. */
	effectSlots?: Partial<Record<EffectSlot, DrawingEffect | null>>;
	scene3d?: DrawingTextScene3D | null;
	shape3d?: DrawingTextShape3D | null;
}

function replace(
	parent: XmlElement,
	names: readonly string[],
	xml: string | undefined,
	schemaOrder = order,
): void {
	const doc = parent.ownerDocument;
	const children = elements(parent).filter((child) => child.namespaceURI === NS.a);
	const old = children.filter((child) => names.includes(child.localName));
	if (xml) {
		const next = elements(parseXml(`<root xmlns:a="${NS.a}">${xml}</root>`).documentElement)[0];
		if (next) {
			const rank = schemaOrder.indexOf(next.localName);
			const before =
				old[0] ?? children.find((child) => schemaOrder.indexOf(child.localName) > rank);
			parent.insertBefore(doc.importNode(next, true), before ?? null);
		}
	}
	for (const child of old) parent.removeChild(child);
}

export function applyDrawingFrameProperties(
	props: XmlElement,
	format: DrawingFrameProperties,
): void {
	if (format.geometry !== undefined) {
		const guides = Object.entries(format.adjustments ?? {})
			.map(([name, value]) => `<a:gd name="${escapeAttr(name)}" fmla="val ${value}"/>`)
			.join('');
		replace(
			props,
			geometry,
			`<a:prstGeom prst="${escapeAttr(format.geometry)}"><a:avLst>${guides}</a:avLst></a:prstGeom>`,
		);
	}
	if (format.fill !== undefined)
		replace(props, fills, format.fill ? drawingFillXml(format.fill) : undefined);
	if (format.line !== undefined)
		replace(props, ['ln'], format.line ? drawingLineXml(format.line) : undefined);
	if (format.effects !== undefined)
		replace(props, effects, format.effects ? drawingEffectsXml(format.effects) : undefined);
	const doc = props.ownerDocument;
	if (format.scene3d !== undefined)
		replace(
			props,
			['scene3d'],
			format.scene3d ? buildXml(writeDrawingTextScene3D(doc, format.scene3d)) : undefined,
		);
	if (format.shape3d !== undefined)
		replace(
			props,
			['sp3d'],
			format.shape3d ? buildXml(writeDrawingTextShape3D(doc, format.shape3d)) : undefined,
		);
	const slots: [string, DrawingEffect | null][] = Object.entries(format.effectSlots ?? {}).map(
		([kind, effect]) => [SLOT_TAGS[kind as EffectSlot], effect ?? null],
	);
	if (format.shadow !== undefined) slots.unshift(['outerShdw', format.shadow]);
	if (!slots.length) return;
	let list = first(props, 'effectLst', NS.a);
	if (!list) {
		replace(props, effects, '<a:effectLst/>');
		list = first(props, 'effectLst', NS.a);
	}
	if (list)
		for (const [tag, effect] of slots)
			replace(list, [tag], effect ? drawingEffectXml(effect) : undefined, effectOrder);
}

/** The single effects Shape Effects sets or clears one at a time, by their `a:effectLst` tag. */
export type EffectSlot = 'innerShadow' | 'glow' | 'softEdge' | 'reflection';
const SLOT_TAGS: Record<EffectSlot, string> = {
	innerShadow: 'innerShdw',
	glow: 'glow',
	softEdge: 'softEdge',
	reflection: 'reflection',
};
