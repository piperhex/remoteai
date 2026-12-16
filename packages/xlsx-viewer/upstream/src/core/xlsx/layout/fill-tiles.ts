import type { PatternType } from '../model';

// 4x4 tiles ('#' = pattern colour) approximating Excel's 8x8 pattern bitmaps.
export const PATTERN_TILES: Partial<Record<PatternType, string[]>> = {
	gray0625: ['#...', '....', '....', '....'],
	gray125: ['#...', '....', '..#.', '....'],
	lightGray: ['#...', '..#.', '#...', '..#.'],
	mediumGray: ['#.#.', '.#.#', '#.#.', '.#.#'],
	darkGray: ['####', '#.#.', '####', '.#.#'],
	darkHorizontal: ['####', '####', '....', '....'],
	lightHorizontal: ['####', '....', '....', '....'],
	darkVertical: ['##..', '##..', '##..', '##..'],
	lightVertical: ['#...', '#...', '#...', '#...'],
	darkDown: ['##..', '.##.', '..##', '#..#'],
	lightDown: ['#...', '.#..', '..#.', '...#'],
	darkUp: ['..##', '.##.', '##..', '#..#'],
	lightUp: ['...#', '..#.', '.#..', '#...'],
	darkGrid: ['####', '##..', '####', '##..'],
	lightGrid: ['####', '#...', '#...', '#...'],
	darkTrellis: ['##.#', '.###', '#.##', '###.'],
	lightTrellis: ['#.#.', '.#..', '#.#.', '...#'],
};

export const svgUrl = (svg: string): string =>
	`url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
