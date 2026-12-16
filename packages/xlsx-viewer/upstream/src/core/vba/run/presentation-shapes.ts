import { VbaHostError } from './host-objects';
import { officeLong, officeNumeric as numeric, officeText } from './office';
import type { VbaHostMember } from './protocol';
import type { VbaWireValue } from './wire';

const dimensions = ['Left', 'Top', 'Width', 'Height', 'Rotation'] as const;
type Dimension = (typeof dimensions)[number];
const increments = {
	IncrementLeft: 'Left',
	IncrementTop: 'Top',
	IncrementRotation: 'Rotation',
} as const;

export type PresentationShapeChange =
	| { member: Dimension; value: number }
	| { member: 'Visible'; value: boolean }
	| { member: 'AlternativeText' | 'Title'; value: string };

export interface PresentationShapePort {
	/** Distances in points and rotation in degrees, as exposed to VBA. */
	readonly properties: () => Record<Dimension, number> & {
		readonly Visible: boolean;
		readonly AlternativeText: string;
		readonly Title: string;
		readonly HasChart: boolean;
		readonly HasTable: boolean;
	};
	readonly change?: (edit: PresentationShapeChange, signal?: AbortSignal) => Promise<void>;
}

export function presentationShapeMembers(writable: boolean): VbaHostMember[] {
	return [
		{ name: 'HasChart', get: true },
		{ name: 'HasTable', get: true },
		...[...dimensions, 'Visible', 'AlternativeText', 'Title'].map((name) => ({
			name,
			get: true,
			let: writable,
		})),
		...(writable
			? Object.keys(increments).map((name) => ({
					name,
					call: true,
					params: ['Increment'],
					required: 1,
				}))
			: []),
	];
}

export function presentationShapeAccess(port?: PresentationShapePort) {
	const read = () => {
		if (!port) throw new VbaHostError(438);
		return port.properties();
	};
	const single = (key: Dimension): VbaWireValue => ({ t: 'single', v: Math.fround(read()[key]) });
	const change = (edit: PresentationShapeChange, signal?: AbortSignal) => {
		if (!port?.change || signal?.aborted) throw new VbaHostError(70);
		if (typeof edit.value === 'number' && !Number.isFinite(edit.value)) throw new VbaHostError(6);
		return port.change(edit, signal);
	};
	return {
		getters: {
			Left: () => single('Left'),
			Top: () => single('Top'),
			Width: () => single('Width'),
			Height: () => single('Height'),
			Rotation: () => single('Rotation'),
			Visible: () => officeLong(read().Visible ? -1 : 0),
			HasChart: () => officeLong(read().HasChart ? -1 : 0),
			HasTable: () => officeLong(read().HasTable ? -1 : 0),
			AlternativeText: () => officeText(read().AlternativeText),
			Title: () => officeText(read().Title),
		},
		let(member: string, _args: readonly VbaWireValue[], value: VbaWireValue, signal?: AbortSignal) {
			if (member === 'Visible') {
				const state = value.t === 'boolean' ? value.v : numeric(value);
				if (state === -3) return change({ member, value: !read().Visible }, signal);
				if (typeof state === 'number' && ![-1, 0, 1].includes(state)) throw new VbaHostError(5);
				return change({ member, value: !!state }, signal);
			}
			if (member === 'AlternativeText' || member === 'Title') {
				if (value.t !== 'string') throw new VbaHostError(13);
				if (value.v.length > 1_000_000) throw new VbaHostError(7);
				return change({ member, value: value.v }, signal);
			}
			const key = dimensions.find((key) => key === member);
			if (!key) throw new VbaHostError(438);
			return change({ member: key, value: numeric(value) }, signal);
		},
		async call(member: string, args: readonly VbaWireValue[], signal?: AbortSignal) {
			if (!Object.hasOwn(increments, member)) throw new VbaHostError(438);
			const key = increments[member as keyof typeof increments];
			await change({ member: key, value: read()[key] + numeric(args[0]) }, signal);
			return undefined;
		},
	};
}
