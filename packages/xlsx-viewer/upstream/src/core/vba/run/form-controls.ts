import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeCollectionClass, officeIndex, officeLong, officeText } from './office';
import type { VbaHostMember } from './protocol';
import { VBA_NAME, VbaProtocolError, type VbaWireObject, type VbaWireValue } from './wire';

export interface VbaUserFormControl {
	readonly name: string;
	readonly kind: 'TextBox' | 'Label' | 'CommandButton' | 'CheckBox';
	readonly caption?: string;
	readonly value?: string | boolean;
	readonly enabled?: boolean;
	readonly visible?: boolean;
}

type Control = {
	-readonly [K in keyof Required<VbaUserFormControl>]: Required<VbaUserFormControl>[K];
};
const kinds = ['TextBox', 'Label', 'CommandButton', 'CheckBox'] as const;

export function formString(value: unknown, limit = 32767): string {
	if (typeof value !== 'string') throw new VbaHostError(13);
	if (value.length > limit) throw new VbaHostError(380);
	return value;
}

export function formFlag(value: VbaWireValue): boolean {
	return value.t === 'boolean' ? value.v : officeIndex(value) !== 0;
}

export function validateControls(
	controls: readonly VbaUserFormControl[],
	reserved: readonly VbaHostMember[],
): Control[] {
	const taken = new Set(reserved.map((m) => m.name.toLowerCase()));
	if (controls.length > 128) throw new VbaProtocolError('A form may expose at most 128 controls.');
	return controls.map((c) => {
		if (
			!VBA_NAME.test(c.name) ||
			c.name.length > 40 ||
			taken.has(c.name.toLowerCase()) ||
			!kinds.includes(c.kind)
		)
			throw new VbaProtocolError('Invalid, duplicate or reserved UserForm control.');
		taken.add(c.name.toLowerCase());
		if (
			c.value !== undefined &&
			(c.kind === 'CheckBox' ? typeof c.value !== 'boolean' : c.kind !== 'TextBox')
		)
			throw new VbaProtocolError('Invalid control value.');
		return {
			name: c.name,
			kind: c.kind,
			enabled: c.enabled ?? true,
			visible: c.visible ?? true,
			caption: formString(c.caption ?? c.name, 255),
			value: c.kind === 'CheckBox' ? c.value === true : formString(c.value ?? ''),
		};
	});
}

export function defineControls(objects: VbaHostObjects) {
	officeCollectionClass(objects, 'Controls');
	for (const kind of kinds) {
		const value = kind === 'TextBox' || kind === 'CheckBox';
		const properties = [
			'Enabled',
			'Visible',
			...(kind === 'TextBox' ? ['Text'] : ['Caption']),
			...(value ? ['Value'] : []),
		];
		objects.defineClass({
			name: kind,
			defaultMember: value ? 'Value' : 'Caption',
			members: [
				{ name: 'Name', get: true, params: [] },
				...properties.map((name) => ({ name, get: true, let: true, params: [] })),
			],
		});
	}
}

export function attachControls(
	objects: VbaHostObjects,
	controls: Control[],
	notify: () => void,
	owner: () => VbaWireObject,
) {
	const data = new Map(controls.map((c) => [c.name.toLowerCase(), c]));
	const control = (name: string) => {
		const item = data.get(name.toLowerCase());
		if (!item) throw new VbaHostError(438);
		return item;
	};
	const refs = new Map<Control, VbaWireObject>();
	for (const c of controls) {
		refs.set(
			c,
			objects.add(c.kind, {
				get(member) {
					switch (member) {
						case 'Name':
							return officeText(c.name);
						case 'Enabled':
							return { t: 'boolean', v: c.enabled };
						case 'Visible':
							return { t: 'boolean', v: c.visible };
						case 'Caption':
							return officeText(c.caption);
						default:
							return typeof c.value === 'boolean'
								? { t: 'boolean', v: c.value }
								: officeText(c.value);
					}
				},
				let(member, _args, value) {
					const before = c.value;
					switch (member) {
						case 'Enabled':
							c.enabled = formFlag(value);
							break;
						case 'Visible':
							c.visible = formFlag(value);
							break;
						case 'Caption':
							c.caption = formString(value.t === 'string' ? value.v : undefined, 255);
							break;
						default:
							c.value =
								c.kind === 'CheckBox'
									? formFlag(value)
									: formString(value.t === 'string' ? value.v : undefined);
					}
					if (before !== c.value) {
						objects.notifyControl(owner(), c.name, 'Change');
						if (c.kind === 'CheckBox') objects.notifyControl(owner(), c.name, 'Click');
					}
					notify();
				},
			}),
		);
	}
	const item = (index?: VbaWireValue) => {
		const c =
			index?.t === 'string' ? data.get(index.v.toLowerCase()) : controls[officeIndex(index)];
		if (!c) throw new VbaHostError(9);
		return refs.get(c)!;
	};
	const collection = objects.add('Controls', {
		get: (member, [index]) => (member === 'Count' ? officeLong(controls.length) : item(index)),
		enumerate: () => [...refs.values()],
	});
	return {
		control,
		get: (name: string) => refs.get(control(name))!,
		collection: (index?: VbaWireValue) =>
			!index || index.t === 'missing' ? collection : item(index),
	};
}
