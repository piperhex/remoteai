import { VbaHostError, type VbaHostObjects } from './host-objects';
import {
	officeCollection,
	officeCollectionClass,
	officeGetters,
	officeIndex,
	officeIndexedProperty,
	officeItem,
	officeLong,
	officeNumeric,
	officeReadClass,
	officeText,
	type VbaOfficeHost,
} from './office';
import type { VbaWireObject, VbaWireValue } from './wire';

import type { VbaOfficePage, VbaOfficeShape, VisualDocument } from './office-documents';

function writeShapeText(
	item: VbaOfficeShape,
	value: VbaWireValue,
	signal?: AbortSignal,
): void | Promise<void> {
	if (!item.replaceText) throw new VbaHostError(70);
	if (value.t !== 'string') throw new VbaHostError(13);
	if (value.v.length > 1_000_000) throw new VbaHostError(7);
	return item.replaceText(value.v, signal);
}

async function shapeCell(
	objects: VbaHostObjects,
	item: VbaOfficeShape,
	shape: VbaWireObject,
	member: string,
	[name, local]: readonly VbaWireValue[],
): Promise<VbaWireValue> {
	if (name?.t !== 'string') throw new VbaHostError(13);
	const key = name.v;
	const read = () => {
		if (!item.cell) throw new VbaHostError(438);
		return item.cell(key);
	};
	const cell = await read();
	if (member === 'CellExistsU') {
		const own = local?.t === 'boolean' ? local.v : officeIndex(local) !== 0;
		return officeLong(cell && (!own || cell.local) ? -1 : 0);
	}
	if (!cell) throw new VbaHostError(9);
	return objects.add('Cell', {
		let(property, _args, value, signal) {
			if (property !== 'ResultIU' || !item.setResultIU || signal?.aborted)
				throw new VbaHostError(70);
			return item.setResultIU(cell.name, officeNumeric(value), signal);
		},
		async get(property): Promise<VbaWireValue> {
			const current = await read();
			if (!current) throw new VbaHostError(424);
			switch (property) {
				case 'Shape':
					return shape;
				case 'Name':
					return officeText(current.name);
				case 'IsInherited':
					return officeLong(current.local ? 0 : -1);
				case 'FormulaU':
					if (current.formula === undefined) throw new VbaHostError(5);
					return officeText(current.formula);
				case 'ResultIU':
					if (current.result === undefined) throw new VbaHostError(13);
					return { t: 'double', v: current.result };
				default:
					throw new VbaHostError(438);
			}
		},
	});
}

/** Visio's current drawing, pages, shapes and visible shape text. */
export function visioVbaHost(
	input: VisualDocument & { readonly activePage: () => number },
): VbaOfficeHost {
	return (objects) => {
		officeReadClass(objects, 'Application', ['Name', 'ActiveDocument', 'ActivePage']);
		objects.defineClass({
			name: 'Cell',
			members: [
				...['Name', 'Shape', 'FormulaU', 'IsInherited'].map((name) => ({ name, get: true })),
				{ name: 'ResultIU', get: true, let: !!input.writableShapes },
			],
		});
		objects.defineClass({
			name: 'Document',
			members: [{ name: 'Name', get: true }, officeIndexedProperty('Pages')],
		});
		const lookups = [
			{ name: 'ItemU', get: true, params: ['NameOrIndex'], required: 1 },
			{ name: 'ItemFromID', get: true, params: ['nID'], required: 1 },
		];
		officeCollectionClass(objects, 'Pages', lookups);
		objects.defineClass({
			name: 'Page',
			members: [
				{ name: 'Name', get: true },
				{ name: 'NameU', get: true },
				{ name: 'Background', get: true },
				{ name: 'Index', get: true },
				{ name: 'PageSheet', get: true },
				{ name: 'Document', get: true },
				{ name: 'Application', get: true },
				{ name: 'ID', get: true },
				officeIndexedProperty('Shapes'),
			],
		});
		officeCollectionClass(objects, 'Shapes', lookups);
		objects.defineClass({
			name: 'Shape',
			members: [
				{ name: 'Name', get: true },
				{ name: 'NameU', get: true },
				{ name: 'ContainingPage', get: true },
				{ name: 'ContainingShape', get: true },
				{ name: 'Parent', get: true },
				{ name: 'Document', get: true },
				{ name: 'Application', get: true },
				{ name: 'Type', get: true },
				{ name: 'OneD', get: true },
				{ name: 'UniqueID', get: true, params: ['fUniqueID'], required: 1 },
				{ name: 'CellsU', get: true, params: ['localeIndependentCellName'], required: 1 },
				{
					name: 'CellExistsU',
					get: true,
					params: ['localeIndependentCellName', 'fExistsLocally'],
					required: 2,
				},
				officeIndexedProperty('Shapes'),
				{ name: 'ID', get: true },
				{ name: 'Text', get: true, let: !!input.writableText },
			],
		});
		function pageSheet(owner: VbaOfficePage): VbaWireObject {
			return shape(owner, owner.pageSheet ?? { name: 'ThePage', shapeType: 1 });
		}
		function shape(
			owner: VbaOfficePage,
			item: VbaOfficeShape,
			parent?: VbaWireObject,
		): VbaWireObject {
			const sheet = item.shapeType === 1;
			const get = officeGetters({
				Name: () => officeText(item.name),
				NameU: () => officeText(item.nameU ?? item.name),
				ID: () => officeLong(item.id ?? 0),
				Text: () => officeText(item.text ?? ''),
				ContainingPage: () => page(owner),
				ContainingShape: () => (sheet ? { t: 'object', id: null } : (parent ?? pageSheet(owner))),
				Parent: () => parent ?? page(owner),
				Document: () => document,
				Application: () => application,
				Type: () => officeLong(item.shapeType ?? (item.children?.length ? 2 : 3)),
				OneD: () => officeLong(item.oneD ? -1 : 0),
				UniqueID: ([arg]) => {
					const flag = officeIndex(arg);
					if (flag === 0 || ((flag === 1 || flag === 3) && item.uniqueId))
						return officeText(item.uniqueId ?? '');
					throw new VbaHostError(70);
				},
				Shapes: ([child]) =>
					sheet
						? shapes(owner, () => owner.shapes, child)
						: shapes(owner, () => item.children ?? [], child, handle),
			});
			const handle: VbaWireObject = objects.add('Shape', {
				get: (member, args) =>
					member === 'CellsU' || member === 'CellExistsU'
						? shapeCell(objects, item, handle, member, args)
						: get(member, args),
				let: (_member, _args, value, signal) => writeShapeText(item, value, signal),
			});
			return handle;
		}
		function shapes(
			owner: VbaOfficePage,
			list: () => readonly VbaOfficeShape[],
			index?: VbaWireValue,
			parent?: VbaWireObject,
		): VbaWireObject {
			const wrap = (item: VbaOfficeShape) => shape(owner, item, parent);
			const lookup = (value: VbaWireValue | undefined, universal: boolean) => {
				if (value?.t !== 'string') return officeItem(list(), value, wrap);
				const key = value.v.toLowerCase();
				const guid = /^\*?\{[0-9a-f-]{36}\}$/u.test(key);
				const deep = guid ? key.startsWith('*') : universal;
				const query = guid && deep ? key.slice(1) : key;
				type Entry = { item: VbaOfficeShape; parent?: Entry };
				const pending: Entry[] = (deep ? owner.shapes : list()).map((item) => ({ item }));
				let found: Entry | undefined;
				let remaining = 100_000;
				while (pending.length) {
					if (--remaining < 0) throw new VbaHostError(7);
					const entry = pending.pop()!;
					const { item } = entry;
					const name = guid ? item.uniqueId : universal ? (item.nameU ?? item.name) : item.name;
					if (name?.toLowerCase() === query) {
						if (found) throw new VbaHostError(9);
						found = entry;
					}
					if (deep)
						for (const child of item.children ?? []) pending.push({ item: child, parent: entry });
				}
				if (!found) throw new VbaHostError(9);
				if (!deep) return wrap(found.item);
				const path: VbaOfficeShape[] = [];
				for (let next = found.parent; next; next = next.parent) {
					if (path.length > 256) throw new VbaHostError(7);
					path.push(next.item);
				}
				let group: VbaWireObject | undefined;
				for (const ancestor of path.reverse()) group = shape(owner, ancestor, group);
				return shape(owner, found.item, group);
			};
			if (index && index.t !== 'missing') return lookup(index, false);
			return officeCollection(objects, 'Shapes', list, wrap, {
				getters: {
					Item: ([value]) => lookup(value, false),
					ItemU: ([value]) => lookup(value, true),
					ItemFromID: ([value]) => wrap(byId(list(), value)),
				},
			});
		}
		function byId<T extends { readonly id?: number }>(
			items: readonly T[],
			value?: VbaWireValue,
		): T {
			const id = officeIndex(value);
			const found = items.filter((item) => item.id === id);
			if (found.length !== 1) throw new VbaHostError(9);
			return found[0]!;
		}
		function page(item: VbaOfficePage): VbaWireObject {
			return objects.add('Page', {
				get: officeGetters({
					Name: () => officeText(item.name),
					NameU: () => officeText(item.nameU ?? item.name),
					Background: () => officeLong(item.background ? -1 : 0),
					PageSheet: () => pageSheet(item),
					Index: () =>
						officeLong(
							item.index ??
								input
									.pages()
									.findIndex((p) => p === item || (p.id !== undefined && p.id === item.id)) + 1,
						),
					Document: () => document,
					Application: () => application,
					ID: () => officeLong(item.id ?? 0),
					Shapes: ([index]) => shapes(item, () => item.shapes, index),
				}),
			});
		}
		const pages = officeCollection(objects, 'Pages', input.pages, page, {
			getters: {
				ItemFromID: ([value]) => page(byId(input.pages(), value)),
				ItemU: ([value]) => {
					if (value?.t !== 'string') return officeItem(input.pages(), value, page);
					const key = value.v.toLowerCase();
					const found = input.pages().filter((p) => (p.nameU ?? p.name).toLowerCase() === key);
					if (found.length !== 1) throw new VbaHostError(9);
					return page(found[0]!);
				},
			},
		});
		const document = objects.add('Document', {
			get: officeGetters({
				Name: () => officeText(input.name()),
				Pages: ([index]) =>
					index && index.t !== 'missing' ? officeItem(input.pages(), index, page) : pages,
			}),
		});
		const application = objects.add('Application', {
			get: officeGetters({
				Name: () => officeText('Microsoft Visio'),
				ActiveDocument: () => document,
				ActivePage: () => {
					const item = input.pages()[input.activePage()];
					return item ? page(item) : { t: 'object', id: null };
				},
			}),
		});
		return {
			constants: objects.defineEnum({
				visGetGUID: 0,
				visGetOrMakeGUID: 1,
				visDeleteGUID: 2,
				visGetOrMakeGUIDWithUndo: 3,
				visTypePage: 1,
				visTypeGroup: 2,
				visTypeShape: 3,
				visTypeForeignObject: 4,
				visTypeGuide: 5,
				visExistsAnywhere: 0,
				visExistsLocally: 1,
			}),
			globals: [
				{ name: 'Application', object: application },
				{ name: 'ActiveDocument', object: document },
			],
			globalObject: application,
			documentObject: (_module, cls) => (cls === 'Document' ? document : undefined),
		};
	};
}
