import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeText } from './office';
import type { VbaOfficeShape } from './office-documents';
import { impressFont, impressFontMembers } from './presentation-font';
import { unoCall, unoRead } from './uno-members';
import type { VbaWireValue } from './wire';

function flag(value?: VbaWireValue) {
	return value?.t === 'boolean' ? value.v : officeIndex(value) !== 0;
}

export const impressProperties = [
	...impressFontMembers,
	unoRead('getPropertyState', 'PropertyName'),
];

/** A local cursor over existing shape text only. A text edit invalidates
 * its offsets. A font edit keeps every cursor on the same text live. */
export function impressTextCursor(objects: VbaHostObjects, writable: boolean) {
	objects.defineClass({
		name: 'ImpressCursor',
		members: [
			...impressProperties,
			unoRead('String'),
			unoRead('getString'),
			unoCall('gotoStart', 'bExpand'),
			unoCall('gotoEnd', 'bExpand'),
			unoRead('goLeft', 'nCount', 'bExpand'),
			unoRead('goRight', 'nCount', 'bExpand'),
			unoCall('collapseToStart'),
			unoCall('collapseToEnd'),
			unoRead('isCollapsed'),
		],
	});
	return (item: VbaOfficeShape, text: () => string) => {
		const source = text();
		if (/\p{Cs}/u.test(source)) throw new VbaHostError(5);
		const revision = item.revision?.();
		let anchor = 0,
			point = 0;
		const range = () => {
			if (item.revision?.() !== revision || text() !== source) throw new VbaHostError(5825);
			return { start: Math.min(anchor, point), end: Math.max(anchor, point) };
		};
		const move = (destination: number, expand: boolean) => {
			if (!expand) anchor = destination;
			point = destination;
		};
		const travel =
			(direction: 1 | -1) =>
			([steps, expand]: readonly VbaWireValue[]): VbaWireValue => {
				range();
				const count = officeIndex(steps);
				if (count < 0 || count > 32767) throw new VbaHostError(5);
				let destination = point;
				let moved = 0;
				while (moved < count && (direction === 1 ? destination < source.length : destination > 0)) {
					destination += direction;
					if (/[\uDC00-\uDFFF]/u.test(source.charAt(destination))) destination += direction;
					moved++;
				}
				move(destination, flag(expand));
				return { t: 'boolean', v: moved === count };
			};
		const string = () => {
			const { start, end } = range();
			return officeText(source.slice(start, end));
		};
		const font = impressFont(item, writable, range);
		return objects.add('ImpressCursor', {
			get: officeGetters({
				...font.getters,
				String: string,
				getString: string,
				goLeft: travel(-1),
				goRight: travel(1),
				isCollapsed: () => {
					const { start, end } = range();
					return { t: 'boolean', v: start === end };
				},
			}),
			let: (member, _args, value, signal) => font.set(member, value, signal),
			call(member, [expand]) {
				const { start, end } = range();
				if (member === 'collapseToStart' || member === 'collapseToEnd')
					move(member === 'collapseToStart' ? start : end, false);
				else move(member === 'gotoStart' ? 0 : source.length, flag(expand));
				return undefined;
			},
		});
	};
}
