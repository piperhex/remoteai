import type { RibbonControl, RibbonTab } from 'ooxml-core/xlsx/ui';
import { formatTabContext, type DrawingFormatAction } from '../../commands/drawing-format';
import { shapeGallery } from '../../commands/insert-shapes';
import { arrangeGroup } from './arrange';

const button = (command: string): RibbonControl => ({ kind: 'button', command, size: 'large' });
const shapes = (command: string): RibbonControl => shapeGallery(command);
const effects = (label: string, command: DrawingFormatAction, shape = false): RibbonControl => ({
	kind: 'menu',
	label,
	size: 'large',
	icon: 'effects',
	items: [
		{ command, label: 'Drop Shadow', arg: true },
		{ command, label: 'No Shadow', arg: false },
		// Shapes also take the other Office effects (Excel's Shape Effects submenus, one pick each).
		...(shape
			? [
					{
						command,
						label: 'Inner Shadow',
						arg: { effect: 'innerShadow', preset: 'insideTopLeft' },
					},
					{ separator: true as const },
					{ command, label: 'Glow', arg: { effect: 'glow', preset: '8:accent1' } },
					{ command, label: 'No Glow', arg: { effect: 'glow', preset: null } },
					{ separator: true as const },
					{ command, label: 'Soft Edges', arg: { effect: 'softEdge', preset: '5' } },
					{ command, label: 'No Soft Edges', arg: { effect: 'softEdge', preset: null } },
					{ separator: true as const },
					{ command, label: 'Reflection', arg: { effect: 'reflection', preset: 'halfTouching' } },
					{ command, label: 'No Reflection', arg: { effect: 'reflection', preset: null } },
				]
			: []),
	],
});

export function pictureFormatTab(): RibbonTab {
	return {
		id: 'picture-format',
		label: 'Picture Format',
		deferControls: true,
		contextual: (ctx) => formatTabContext(ctx, 'picture'),
		groups: [
			{
				id: 'adjust',
				label: 'Adjust',
				controls: [
					button('picture.corrections'),
					{
						kind: 'menu',
						label: 'Color',
						size: 'large',
						icon: 'xl-themeColors',
						items: [
							{ command: 'picture.color', label: 'Grayscale', arg: true },
							{ command: 'picture.color', label: 'Original Color', arg: false },
						],
					},
					button('picture.artistic-effects'),
					button('picture.compress'),
					button('picture.change'),
					button('picture.reset'),
				],
			},
			{
				id: 'picture-styles',
				label: 'Picture Styles',
				controls: [
					{
						kind: 'gallery',
						command: 'picture.style',
						columns: 7,
						items: () => [],
						loadItems: async () =>
							(await import('../../commands/drawing-format-styles')).pictureStyleTiles,
					},
					button('picture.border'),
					effects('Picture Effects', 'picture.effects'),
				],
			},
			{ id: 'accessibility', label: 'Accessibility', controls: [button('drawing.alt-text')] },
			arrangeGroup(),
			{ id: 'size', label: 'Size', controls: [button('picture.crop'), button('drawing.size')] },
		],
	};
}

export function shapeFormatTab(): RibbonTab {
	return {
		id: 'shape-format',
		label: 'Shape Format',
		deferControls: true,
		contextual: (ctx) => formatTabContext(ctx, 'shape'),
		groups: [
			{
				id: 'insert-shapes',
				label: 'Insert Shapes',
				controls: [
					shapes('insert.shapes'),
					shapes('drawing.edit-shape'),
					button('insert.text-box'),
				],
			},
			{
				id: 'shape-styles',
				label: 'Shape Styles',
				controls: [
					{
						kind: 'gallery',
						command: 'drawing.shape-style',
						columns: 7,
						items: () => [],
						loadItems: async (ctx) =>
							(await import('../../commands/drawing-format-styles')).shapeStyleTiles(
								ctx.workbook(),
								ctx.t,
							),
					},
					button('drawing.shape-fill'),
					button('drawing.shape-outline'),
					effects('Shape Effects', 'drawing.shape-effects', true),
				],
			},
			{
				id: 'word-art-styles',
				label: 'WordArt Styles',
				controls: [
					{
						kind: 'gallery',
						command: 'drawing.word-art-style',
						items: () => [],
						loadItems: async (ctx) =>
							(await import('../../commands/drawing-format-styles')).wordArtStyleTiles(ctx.t),
					},
					button('drawing.text-fill'),
					button('drawing.text-outline'),
					effects('Text Effects', 'drawing.text-effects'),
				],
			},
			{ id: 'accessibility', label: 'Accessibility', controls: [button('drawing.alt-text')] },
			arrangeGroup(),
			{ id: 'size', label: 'Size', controls: [button('drawing.size')] },
		],
	};
}
