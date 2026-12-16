import { VbaHostError } from './host-objects';
import { officeIndex, officeLong, officeText } from './office';
import type { VbaWireObject, VbaWireValue } from './wire';

/** Only explicitly declared members of document objects can be called. */
export const unoRead = (name: string, ...params: string[]) => ({
	name,
	get: true,
	params,
	required: params.length,
});
export const unoCall = (name: string, ...params: string[]) => ({
	name,
	call: true,
	params,
	required: params.length,
});
export const unoProperty = (name: string) => [
	{ name, get: true, let: true, params: [] },
	unoRead('get' + name),
	unoCall('set' + name, 'NewValue'),
];

export function unoString(value?: VbaWireValue): string {
	if (value?.t !== 'string') throw new VbaHostError(13);
	return value.v;
}

export const unoIndexMembers = [
	unoRead('Count'),
	unoRead('getCount'),
	unoRead('hasElements'),
	unoRead('getByIndex', 'Index'),
];

/** UNO XIndexAccess is zero based. Do not allocate a handle for every item. */
export function unoIndexAccess<T>(items: () => readonly T[], wrap: (item: T) => VbaWireObject) {
	const count = () => officeLong(items().length);
	return {
		Count: count,
		getCount: count,
		hasElements: (): VbaWireValue => ({ t: 'boolean', v: items().length > 0 }),
		getByIndex: ([index]: readonly VbaWireValue[]) => {
			const i = officeIndex(index);
			const entries = items();
			if (i < 0 || i >= entries.length || entries[i] === undefined) throw new VbaHostError(9);
			return wrap(entries[i]);
		},
	};
}

function namesOf<T>(items: readonly T[], name: (item: T) => string): VbaWireValue {
	if (items.length > 4096) throw new VbaHostError(7);
	let chars = 0;
	const names = items.map((item) => {
		const text = name(item);
		chars += text.length;
		if (chars > 1_000_000) throw new VbaHostError(7);
		return officeText(text);
	});
	return { t: 'array', bounds: [[0, names.length - 1]], items: names };
}

export const unoNameMembers = [unoRead('ElementNames'), unoRead('getElementNames')];
export function unoNames(items: () => readonly { readonly name: string }[]) {
	const list = () => namesOf(items(), (item) => item.name);
	return { ElementNames: list, getElementNames: list };
}

/** XServiceInfo probes only the declared local services. No service creation or discovery. */
export const unoServiceMembers = [
	unoRead('supportsService', 'ServiceName'),
	unoRead('getSupportedServiceNames'),
	unoRead('SupportedServiceNames'),
];
export function unoServices(...services: string[]) {
	const list = () => namesOf(services, (service) => service);
	return {
		supportsService: ([name]: readonly VbaWireValue[]): VbaWireValue => ({
			t: 'boolean',
			v: services.includes(unoString(name)),
		}),
		getSupportedServiceNames: list,
		SupportedServiceNames: list,
	};
}
