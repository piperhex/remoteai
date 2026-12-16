import { VbaHostError } from './host-objects';
import { presentationTextRanges } from './presentation-text';
import type { PresentationFontPort } from './presentation-font';
import {
	presentationShapeAccess,
	presentationShapeMembers,
	type PresentationShapePort,
} from './presentation-shapes';
import {
	officeCollection,
	officeCollectionClass,
	officeGetters,
	officeIndex,
	officeIndexedProperty,
	officeItem,
	officeLong,
	officeReadClass,
	officeText,
	type VbaOfficeHost,
} from './office';
import type { VbaWireObject } from './wire';

export interface VbaOfficeNamedItem {
	readonly name: string;
	readonly nameU?: string;
}

export interface VbaOfficeShape extends VbaOfficeNamedItem {
	readonly shapeType?: number;
	readonly oneD?: boolean;
	readonly cell?: (
		name: string,
	) => Promise<import('../../visio/sheet-lookup').VisioSheetCell | undefined>;
	readonly setResultIU?: (name: string, result: number, signal?: AbortSignal) => Promise<void>;
	readonly presentation?: PresentationShapePort;
	readonly font?: PresentationFontPort;
	/** Absent for a PowerPoint shape without a text frame. */
	readonly text?: string;
	readonly revision?: () => object | undefined;
	readonly uniqueId?: string;
	readonly children?: readonly VbaOfficeShape[];
	/** The editor owns the write, including history, document identity and protection checks. */
	readonly replaceText?: (text: string, signal?: AbortSignal) => void | Promise<void>;
	readonly id?: number;
	readonly title?: boolean;
}

export interface VbaOfficePage extends VbaOfficeNamedItem {
	readonly index?: number;
	readonly pageSheet?: VbaOfficeShape;
	readonly shapes: readonly VbaOfficeShape[];
	readonly id?: number;
	readonly background?: boolean;
}

export type VisualDocument = {
	readonly name: () => string;
	readonly pages: () => readonly VbaOfficePage[];
	readonly writableText?: boolean;
	readonly writableShapes?: boolean;
};

/** PowerPoint's current presentation, slides, shapes and shape text. */
export function powerPointVbaHost(input: VisualDocument): VbaOfficeHost {
	return (objects) => {
		officeReadClass(objects, 'Application', ['Name', 'ActivePresentation']);
		objects.defineClass({
			name: 'Presentation',
			members: [
				{ name: 'Name', get: true },
				{ name: 'Application', get: true },
				officeIndexedProperty('Slides'),
			],
		});
		officeCollectionClass(objects, 'Slides', [
			{ name: 'FindBySlideID', get: true, params: ['SlideID'], required: 1 },
		]);
		objects.defineClass({
			name: 'Slide',
			members: [
				{ name: 'Name', get: true },
				{ name: 'SlideID', get: true },
				{ name: 'SlideIndex', get: true },
				{ name: 'Application', get: true },
				{ name: 'Parent', get: true },
				officeIndexedProperty('Shapes'),
			],
		});
		officeCollectionClass(objects, 'Shapes', [
			{ name: 'HasTitle', get: true },
			{ name: 'Title', get: true },
		]);
		officeCollectionClass(objects, 'GroupShapes');
		objects.defineClass({
			name: 'Shape',
			members: [
				...presentationShapeMembers(!!input.writableShapes),
				...[
					'Name',
					'Id',
					'HasTextFrame',
					'TextFrame',
					'Child',
					'ParentGroup',
					'Application',
					'Parent',
				].map((name) => ({ name, get: true })),
				officeIndexedProperty('GroupItems'),
			],
		});
		officeReadClass(objects, 'TextFrame', ['HasText', 'TextRange']);
		const textRange = presentationTextRanges(objects, !!input.writableText);
		const shape = (
			item: VbaOfficeShape,
			owner: VbaWireObject,
			parent?: VbaWireObject,
		): VbaWireObject => {
			const access = presentationShapeAccess(item.presentation);
			const handle: VbaWireObject = objects.add('Shape', {
				let: access.let,
				call: access.call,
				get: officeGetters({
					...access.getters,
					Application: () => application,
					Parent: () => owner,
					Name: () => officeText(item.name),
					Id: () => officeLong(item.id ?? 0),
					Child: () => officeLong(parent ? -1 : 0),
					ParentGroup: () => {
						if (!parent) throw new VbaHostError(438);
						return parent;
					},
					GroupItems: ([index]) => {
						const members = () => {
							const children = item.children;
							if (!children) throw new VbaHostError(438);
							return children;
						};
						const child = (entry: VbaOfficeShape) => shape(entry, owner, handle);
						if (index && index.t !== 'missing') return officeItem(members(), index, child);
						members();
						return officeCollection(objects, 'GroupShapes', members, child);
					},
					HasTextFrame: () => officeLong(item.text === undefined ? 0 : -1),
					TextFrame: () => {
						if (item.text === undefined) throw new VbaHostError(438);
						return objects.add('TextFrame', {
							get: officeGetters({
								HasText: () => officeLong(item.text?.length ? -1 : 0),
								TextRange: () => textRange(item),
							}),
						});
					},
				}),
			});
			return handle;
		};
		const slide = (item: VbaOfficePage): VbaWireObject => {
			const topLevel = (entry: VbaOfficeShape) => shape(entry, handle);
			const handle: VbaWireObject = objects.add('Slide', {
				get: officeGetters({
					Name: () => officeText(item.name),
					SlideID: () => officeLong(item.id ?? 0),
					SlideIndex: () =>
						officeLong(
							item.index ??
								input
									.pages()
									.findIndex((s) => s === item || (s.id !== undefined && s.id === item.id)) + 1,
						),
					Parent: () => presentation,
					Application: () => application,
					Shapes: ([index]) =>
						index && index.t !== 'missing'
							? officeItem(item.shapes, index, topLevel)
							: officeCollection(objects, 'Shapes', () => item.shapes, topLevel, {
									getters: {
										HasTitle: () => officeLong(item.shapes.some((entry) => entry.title) ? -1 : 0),
										Title: () => {
											const title = item.shapes.find((entry) => entry.title);
											if (!title) throw new VbaHostError(9, 'The slide has no title.');
											return topLevel(title);
										},
									},
								}),
				}),
			});
			return handle;
		};
		const slides = officeCollection(objects, 'Slides', input.pages, slide, {
			getters: {
				FindBySlideID: ([id]) => {
					const number = officeIndex(id);
					const item = input.pages().find((page) => page.id === number);
					if (!item) throw new VbaHostError(9, 'The slide ID was not found.');
					return slide(item);
				},
			},
		});
		const presentation: VbaWireObject = objects.add('Presentation', {
			get: officeGetters({
				Application: () => application,
				Name: () => officeText(input.name()),
				Slides: ([index]) =>
					index && index.t !== 'missing' ? officeItem(input.pages(), index, slide) : slides,
			}),
		});
		const application: VbaWireObject = objects.add('Application', {
			get: officeGetters({
				Name: () => officeText('Microsoft PowerPoint'),
				ActivePresentation: () => presentation,
			}),
		});
		return {
			constants: objects.defineEnum({
				msoTrue: -1,
				msoFalse: 0,
				msoTriStateMixed: -2,
				msoTriStateToggle: -3,
			}),
			globals: [
				{ name: 'Application', object: application },
				{ name: 'ActivePresentation', object: presentation },
			],
		};
	};
}

export { visioVbaHost } from './office-visio';
