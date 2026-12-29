import { expect, it } from 'vitest';
import { DIMENSION, MAX_PIXELS, previewBox, resized } from '../../../../../shared/android-display/resolution';

const original = { width: 720, height: 1280 };

it('changes only the selected axes and aligns changed dimensions to encoder steps', () => {
  const odd = { width: 721, height: 1279 };
  expect(resized(odd, 'right', 82, -900)).toEqual({ width: 800, height: 1279 });
  expect(resized(odd, 'bottom', 900, -159)).toEqual({ width: 721, height: 1120 });
  expect(resized(odd, 'corner', 82, -159)).toEqual({ width: 800, height: 1120 });
  expect(resized(odd, 'corner', -2, 3)).toEqual(odd);
  expect(resized(odd, 'corner', 0, 0)).toEqual(odd);
});

it('protects the pixel budget without resizing the fixed edge', () => {
  const wide = { width: 4096, height: 2000 };
  expect(resized(wide, 'bottom', -2000, 600)).toEqual({ width: 4096, height: 2160 });
  const tall = { width: 2000, height: 4096 };
  expect(resized(tall, 'right', 600, -2000)).toEqual({ width: 2160, height: 4096 });
  const unaligned = { width: 3001, height: 2948 };
  expect(resized(unaligned, 'right', 600, 0)).toEqual(unaligned);
  expect(resized(unaligned, 'corner', 40, 1000)).toEqual(unaligned);
  expect(resized(original, 'corner', -2000, -3000)).toEqual({ width: 240, height: 240 });
  expect(resized(original, 'right', 8000, 0)).toEqual({ width: 4096, height: 1280 });
  expect(resized(original, 'corner', 5000, 5000)).toEqual({ width: 2968, height: 2968 });
});

it('keeps corner drags valid across portrait, landscape, square and near-limit displays', () => {
  const large = { width: 2160, height: 4096 };
  for (const size of [original, large, { width: 4000, height: 2208 }, { width: 2968, height: 2968 }]) {
    for (const dx of [-4096, -800, 0, 8, 200, 4096]) for (const dy of [-4096, -800, 0, 8, 200, 4096]) {
      const next = resized(size, 'corner', dx, dy);
      expect(next.width * next.height).toBeLessThanOrEqual(MAX_PIXELS);
      for (const side of [next.width, next.height]) {
        expect(side).toBeGreaterThanOrEqual(DIMENSION.min);
        expect(side).toBeLessThanOrEqual(DIMENSION.max);
        expect(side % DIMENSION.step).toBe(0);
      }
    }
  }
});

it('previews at the initial scale and keeps fitted grips in view without limiting zoomed content', () => {
  const rendered = { width: 360, height: 640 };
  const space = { width: 600, height: 640 };
  const next = { width: 1024, height: 1200 };
  expect(previewBox(original, next, rendered, space)).toEqual({ width: 512, height: 600, left: -32, top: 0 });
  expect(previewBox(original, next, rendered)).toEqual({ width: 512, height: 600, left: 0, top: 0 });
  const taller = { width: 720, height: 1600 };
  expect(previewBox(original, taller, rendered, space)).toEqual({ width: 288, height: 640, left: 0, top: 0 });
});
