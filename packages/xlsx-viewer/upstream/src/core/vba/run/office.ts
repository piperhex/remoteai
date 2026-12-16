import { VbaHostError, type VbaHostObjects } from './host-objects';
import type { VbaHostEvent, VbaHostMember } from './protocol';
import type { VbaWorkbookEvent, VbaWorksheetEvent } from './excel-events';
import type { VbaWireObject, VbaWireValue } from './wire';

export interface VbaOfficeBindings {
	readonly globals: readonly { readonly name: string; readonly object: VbaWireObject }[];
	readonly constants?: Readonly<Record<string, number | string | boolean>>;
	readonly globalObject?: VbaWireObject;
	readonly documentObject?: (module: string, className: string) => VbaWireObject | undefined;
	/** Resolve editor actions to subscribed handlers after loading the workbook. */
	readonly worksheetEvents?: (action: VbaWorksheetEvent) => readonly VbaHostEvent[];
	/** Invoke these handlers with fireEvent and read the returned Cancel argument before saving or closing. */
	readonly workbookEvents?: (action: VbaWorkbookEvent) => readonly VbaHostEvent[];
}

export type VbaOfficeHost = (objects: VbaHostObjects) => VbaOfficeBindings;

export function officeText(v: string): VbaWireValue {
	if (v.length > 1_000_000) throw new VbaHostError(7);
	return { t: 'string', v };
}
export const officeLong = (v: number): VbaWireValue => ({
	t: 'long',
	v: Number.isInteger(v) && v >= -2_147_483_648 && v <= 2_147_483_647 ? v : 0,
});

type Getter = (args: readonly VbaWireValue[]) => VbaWireValue;

export function officeGetters(getters: Readonly<Record<string, Getter>>) {
	return (member: string, args: readonly VbaWireValue[]): VbaWireValue => {
		const get = Object.hasOwn(getters, member) ? getters[member] : undefined;
		if (!get) throw new VbaHostError(438);
		return get(args);
	};
}

export function officeReadClass(objects: VbaHostObjects, name: string, members: readonly string[]) {
	objects.defineClass({ name, members: members.map((name) => ({ name, get: true })) });
}

export function officeCollectionClass(
	objects: VbaHostObjects,
	name: string,
	extraMembers: readonly VbaHostMember[] = [],
) {
	const members: readonly VbaHostMember[] = [
		{ name: 'Count', get: true },
		{ name: 'Item', get: true, params: ['Index'], required: 1 },
		...extraMembers,
	];
	objects.defineClass({ name, members, defaultMember: 'Item', enumerable: true });
}

const COLLECTION_LIMIT = 4096;

export function officeCollection<T extends { readonly name: string }>(
	objects: VbaHostObjects,
	className: string,
	items: () => readonly T[],
	wrap: (item: T) => VbaWireObject,
	options: {
		readonly error?: number;
		readonly getters?: Readonly<Record<string, Getter>>;
	} = {},
): VbaWireObject {
	return objects.add(className, {
		get: officeGetters({
			Count: () => officeLong(items().length),
			Item: ([index]) => officeItem(items(), index, wrap, options.error),
			...options.getters,
		}),
		enumerate: () => {
			const entries = items();
			if (entries.length > COLLECTION_LIMIT) throw new VbaHostError(7);
			return entries.map(wrap);
		},
	});
}

export function officeItem<T extends { readonly name: string }>(
	items: readonly T[],
	index: VbaWireValue | undefined,
	wrap: (item: T) => VbaWireObject,
	error = 9,
): VbaWireObject {
	const item =
		index?.t === 'string'
			? items.find((entry) => entry.name.toLowerCase() === index.v.toLowerCase())
			: items[officeIndex(index) - 1];
	if (!item) throw new VbaHostError(error);
	return wrap(item);
}

export function officeNumeric(value?: VbaWireValue): number {
	if (
		value &&
		value.t !== 'error' &&
		value.t !== 'date' &&
		'v' in value &&
		typeof value.v === 'number' &&
		Number.isFinite(value.v)
	)
		return value.v;
	throw new VbaHostError(13);
}

export function officeIndex(value: VbaWireValue | undefined): number {
	switch (value?.t) {
		case 'byte':
		case 'integer':
		case 'long':
		case 'single':
		case 'double':
			if (Number.isSafeInteger(value.v)) return value.v;
	}
	throw new VbaHostError(13);
}

export function officeIndexedProperty(name: string): VbaHostMember {
	return { name, get: true, params: ['Index'] };
}
