import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters } from './office';
import type { VbaOfficePage, VbaOfficeShape, VisualDocument } from './office-documents';
import { unoCall, unoIndexAccess, unoIndexMembers, unoRead } from './uno-members';
import type { VbaWireObject, VbaWireValue } from './wire';

export interface ImpressViewPort {
	/** Zero-based page index. Hosts which rebuild page/shape objects supply stable ids. */
	readonly currentPage?: () => number;
	readonly setCurrentPage?: (index: number) => void;
	/** Zero-based top-level shape indices on the current page. */
	readonly selectedShapes?: () => readonly number[];
	readonly selectShape?: (index: number) => boolean;
}

export const viewMembers = [
	unoRead('CurrentController'),
	unoRead('getCurrentController'),
	unoRead('CurrentSelection'),
	unoRead('getCurrentSelection'),
];

type Identity = { readonly id?: number };
const same = (item: Identity, other: Identity) =>
	item === other || (item.id !== undefined && item.id === other.id);

function indexOf<T extends Identity>(items: readonly T[], item: T) {
	let index = -1;
	for (const [i, candidate] of items.entries()) {
		if (!same(candidate, item)) continue;
		if (index !== -1) throw new VbaHostError(5825);
		index = i;
	}
	if (index < 0) throw new VbaHostError(5825);
	return index;
}

export function impressView(
	objects: VbaHostObjects,
	input: VisualDocument & ImpressViewPort,
	wrapPage: (page: VbaOfficePage) => VbaWireObject,
	wrapShape: (page: VbaOfficePage, shape: VbaOfficeShape) => VbaWireObject,
) {
	const pages = new WeakMap<object, VbaOfficePage>();
	const shapes = new WeakMap<object, { page: VbaOfficePage; shape: VbaOfficeShape }>();
	const lookup = (arg?: VbaWireValue) => {
		const key = arg?.t === 'object' && arg.id && objects.objectKey(arg.id);
		if (!key) throw new VbaHostError(13);
		return key;
	};
	objects.defineClass({ name: 'ImpressSelection', members: unoIndexMembers });
	objects.defineClass({
		name: 'ImpressController',
		members: [
			{ ...unoRead('CurrentPage'), set: true },
			unoRead('getCurrentPage'),
			unoCall('setCurrentPage', 'xPage'),
			unoRead('Selection'),
			unoRead('getSelection'),
			unoRead('select', 'xSelection'),
		],
	});
	const active = () => {
		if (!input.currentPage) throw new VbaHostError(438);
		const page = input.pages()[input.currentPage()];
		if (!page) throw new VbaHostError(9);
		return page;
	};
	const getPage = () => wrapPage(active());
	const setPage = (arg?: VbaWireValue) => {
		if (!input.setCurrentPage) throw new VbaHostError(438);
		const page = pages.get(lookup(arg));
		if (!page) throw new VbaHostError(13);
		input.setCurrentPage(indexOf(input.pages(), page));
	};
	const selection = () => {
		if (!input.selectedShapes) throw new VbaHostError(438);
		const page = active();
		const indices = input.selectedShapes();
		if (indices.length > 4096) throw new VbaHostError(7);
		const candidates = page.shapes;
		const selected = indices.map((i) => {
			if (!Number.isInteger(i) || !candidates[i]) throw new VbaHostError(9);
			return candidates[i];
		});
		return objects.add('ImpressSelection', {
			get: officeGetters(
				unoIndexAccess(
					() => selected,
					(item) => wrapShape(page, item),
				),
			),
		});
	};
	const select = ([arg]: readonly VbaWireValue[]): VbaWireValue => {
		if (!input.selectShape) throw new VbaHostError(438);
		const target = shapes.get(lookup(arg));
		if (!target) throw new VbaHostError(13);
		const page = active();
		if (!same(page, target.page)) throw new VbaHostError(5825);
		const index = indexOf(page.shapes, target.shape);
		return { t: 'boolean', v: input.selectShape(index) };
	};
	const controller = objects.add('ImpressController', {
		get: officeGetters({
			CurrentPage: getPage,
			getCurrentPage: getPage,
			Selection: selection,
			getSelection: selection,
			select,
		}),
		call: (_member, [arg]) => {
			setPage(arg);
			return undefined;
		},
		set: (_member, _args, arg) => setPage(arg),
	});
	return {
		page: (handle: VbaWireObject, page: VbaOfficePage) => {
			pages.set(objects.objectKey(handle.id!)!, page);
			return handle;
		},
		shape: (handle: VbaWireObject, page: VbaOfficePage, shape: VbaOfficeShape) => {
			shapes.set(objects.objectKey(handle.id!)!, { page, shape });
			return handle;
		},
		getters: {
			CurrentController: () => controller,
			getCurrentController: () => controller,
			CurrentSelection: selection,
			getCurrentSelection: selection,
		},
	};
}
