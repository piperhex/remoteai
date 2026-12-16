import { VbaHostError } from './host-objects';
import { impressView, viewMembers, type ImpressViewPort } from './impress-view';
import { officeGetters, officeText, type VbaOfficeHost } from './office';
import {
	powerPointVbaHost,
	type VbaOfficePage,
	type VbaOfficeShape,
	type VisualDocument,
} from './office-documents';
import { replaceShapeText } from './presentation-text';
import { impressFont } from './presentation-font';
import { impressProperties, impressTextCursor } from './impress-cursor';
import { unoConstants } from './uno-font';
import {
	unoServiceMembers,
	unoServices,
	unoNameMembers,
	unoNames,
	unoIndexAccess,
	unoIndexMembers,
	unoProperty,
	unoRead,
	unoString,
} from './uno-members';
import type { VbaWireObject, VbaWireValue } from './wire';

const named = [unoRead('Name'), unoRead('getName')];

/** Impress XDrawPagesSupplier and XShapes on the same presentation as PowerPoint. */
export function impressVbaHost(input: VisualDocument & ImpressViewPort): VbaOfficeHost {
	return (objects) => {
		const office = powerPointVbaHost(input)(objects);
		const cursor = impressTextCursor(objects, !!input.writableText);
		objects.defineClass({
			name: 'ImpressDocument',
			members: [
				...unoServiceMembers,
				...viewMembers,
				unoRead('DrawPages'),
				unoRead('getDrawPages'),
			],
		});
		objects.defineClass({
			name: 'ImpressPages',
			members: [
				...unoIndexMembers,
				...unoNameMembers,
				unoRead('getByName', 'Name'),
				unoRead('hasByName', 'Name'),
			],
		});
		objects.defineClass({ name: 'ImpressPage', members: [...named, ...unoIndexMembers] });
		objects.defineClass({
			name: 'ImpressShape',
			members: [
				...named,
				...unoIndexMembers,
				unoRead('Text'),
				unoRead('getText'),
				unoRead('createTextCursor'),
				...impressProperties,
				...unoProperty('String'),
			],
		});

		function shape(item: VbaOfficeShape, depth = 0): VbaWireObject {
			if (depth > 64) throw new VbaHostError(7);
			let revision = item.revision?.();
			const current = () => {
				if (item.revision && revision !== item.revision()) throw new VbaHostError(5825);
			};
			const name = () => officeText(item.name);
			const children = () => {
				const list = item.children;
				if (!list) throw new VbaHostError(438);
				return list;
			};
			const text = () => {
				current();
				const value = item.text;
				if (value === undefined) throw new VbaHostError(438);
				if (value.length > 1_000_000) throw new VbaHostError(7);
				return value.replace(/\r\n?|\v/g, '\n');
			};
			const asText = () => {
				if (item.text === undefined) throw new VbaHostError(438);
				return handle;
			};
			const string = () => officeText(text());
			const font = impressFont(item, !!input.writableText, () => {
				text();
				return undefined;
			});
			const write = async (value?: VbaWireValue, signal?: AbortSignal) => {
				if (!input.writableText || !item.replaceText) throw new VbaHostError(70);
				const next = unoString(value);
				if (next.length > 1_000_000) throw new VbaHostError(7);
				const result = next.replace(/\r\n?|\v/g, '\n');
				if (text() !== result) {
					await replaceShapeText(item, result, signal);
					revision = item.revision?.();
				}
			};
			const handle: VbaWireObject = objects.add('ImpressShape', {
				get: officeGetters({
					...font.getters,
					createTextCursor: () => cursor(item, text),
					...unoIndexAccess(children, (child) => shape(child, depth + 1)),
					Name: name,
					getName: name,
					String: string,
					getString: string,
					Text: asText,
					getText: asText,
				}),
				let: (member, _args, value, signal) =>
					member === 'String' ? write(value, signal) : font.set(member, value, signal),
				async call(_member, [value], signal) {
					await write(value, signal);
					return undefined;
				},
			});
			return handle;
		}
		const view = impressView(objects, input, page, topShape);
		function topShape(owner: VbaOfficePage, item: VbaOfficeShape): VbaWireObject {
			return view.shape(shape(item), owner, item);
		}
		function page(item: VbaOfficePage): VbaWireObject {
			const name = () => officeText(item.name);
			const handle = objects.add('ImpressPage', {
				get: officeGetters({
					...unoIndexAccess(
						() => item.shapes,
						(child) => topShape(item, child),
					),
					Name: name,
					getName: name,
				}),
			});
			return view.page(handle, item);
		}
		const find = (arg?: VbaWireValue) => {
			const name = unoString(arg);
			if (name.length > 1_000_000) throw new VbaHostError(7);
			return input.pages().find((item) => item.name === name);
		};
		const pages = objects.add('ImpressPages', {
			get: officeGetters({
				...unoIndexAccess(() => input.pages(), page),
				...unoNames(() => input.pages()),
				getByName: ([arg]) => {
					const item = find(arg);
					if (!item) throw new VbaHostError(9);
					return page(item);
				},
				hasByName: ([arg]) => ({ t: 'boolean', v: !!find(arg) }),
			}),
		});
		const document = objects.add('ImpressDocument', {
			get: officeGetters({
				...unoServices('com.sun.star.presentation.PresentationDocument'),
				...view.getters,
				DrawPages: () => pages,
				getDrawPages: () => pages,
			}),
		});
		return {
			...office,
			globals: [
				...office.globals,
				{ name: 'ThisComponent', object: document },
				{ name: 'com', object: unoConstants(objects, undefined, true) },
			],
		};
	};
}
