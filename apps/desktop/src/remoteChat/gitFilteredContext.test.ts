import { expect, it, vi } from 'vitest';
import { gitSample } from '../../e2e/git-diff-sample';
import { mobileDiffFiles, mobileDiffSample } from '../../e2e/git-mobile-diff-fixture';
import { filteredReader } from '../../../../shared/git/diff/filtered';
import { buildComparison } from '../../../../shared/git/diff/model';
import { foldRange, openFold } from '../../../../shared/git/diff/folding';

const path = 'sample.js';

it('uses the real 100k-line Git patch on a phone without its own Git binary', () => {
  const { old, next } = mobileDiffFiles();
  const sample = gitSample(old, next);
  expect(sample).toEqual({ ...mobileDiffSample(), lines: 100_000 });
  expect(sample.patch.split('\n').indexOf('+const last = 22;')).toBe(32);
});

const data = (text: string) => ({
  kind: 'diff' as const, text, truncated: false, digest: 'regular', canEdit: true, canSplit: true,
});

it('keeps the expansion available for hidden trailing deletions after a missing-newline marker', async () => {
  const common = ['line0', 'line1', 'line2'];
  const old = ['before', ...common, ''];
  const sample = gitSample(old, ['after', ...common], { finalNewline: false });
  const original = vi.fn(async () => data(sample.patch));
  const read = filteredReader(async preview => preview ? { lines: sample.lines } : sample,
    path, sample.ignored, original);
  expect(buildComparison(path, sample.ignored).hasGaps).toBe(true);
  expect(buildComparison(path, sample.ignored, await read(true)).hasGaps).toBe(true);
  expect(original).not.toHaveBeenCalled();
  const model = buildComparison(path, sample.ignored, await read(false));
  expect(model.expanded).toBe(true);
  expect(model.blocks.flatMap(block => block.left.map(item => item.line.text))).toEqual(old);
});

it('preserves a literal final carriage return before the Git missing-newline marker', async () => {
  const prefix = ['1', '2', '3', '4'];
  const sample = gitSample([...prefix, 'x'], [...prefix, 'y\r'], { finalNewline: false });
  const read = filteredReader(async () => sample, path, sample.ignored, async () => data(sample.patch));
  const model = buildComparison(path, sample.ignored, await read(false));
  expect(model.expanded).toBe(true);
  expect(model.changes[0].right[0].line.text).toBe('y\r');
});

function example(deletions: boolean) {
  const old = Array.from({ length: 250 }, (_, i) => 'line ' + (i + 1));
  const next = old.slice();
  next[59] = 'first real edit';
  next[199] = 'second real edit';
  next[198] = ' line  199 '; // Git emits the new text in the second hunk's context.
  next[98] = 'line    99';
  const side = deletions ? old : next;
  for (const index of [225, 150, 9]) side.splice(index, 0, '', ' \t');
  old.splice(120, 0, '');
  next.splice(125, 0, '');
  return { old, next, sample: gitSample(old, next) };
}

it.each([true, false])('maps ignored blanks before, between and after real edits (deletions %s)', async deletions => {
  const { old, next, sample } = example(deletions);
  const original = vi.fn(async () => data(sample.patch));
  const read = filteredReader(async preview => preview ? { lines: sample.lines } : sample,
    path, sample.ignored, original);
  const preview = buildComparison(path, sample.ignored, await read(true), new Map());
  expect(original).not.toHaveBeenCalled();
  expect(preview.blocks.filter(block => block.fold)).toHaveLength(3);
  const source = await read(false);
  expect(source.before).toEqual(old);
  const closed = buildComparison(path, sample.ignored, source, new Map());
  const [first, middle, last] = closed.blocks.flatMap(block => block.fold ? [block.fold] : []);
  for (const fold of [first, middle, last]) {
    expect(fold.oldCount - fold.newCount).toBe(deletions ? 2 : -2);
  }
  expect(foldRange(first, true)).not.toEqual(foldRange(first));
  const once = buildComparison(path, sample.ignored, source, openFold(new Map(), middle.id));
  expect(once.blocks.filter(block => block.fold)[1].fold).toMatchObject({
    oldStart: middle.oldStart + 4, newStart: middle.newStart + 4,
    oldCount: middle.oldCount - 8, newCount: middle.newCount - 8,
  });
  const full = buildComparison(path, sample.ignored, source, 'all');
  expect(full.expanded).toBe(true);
  expect(full.changes).toHaveLength(2);
  const offsets = sample.ignored.split('\n').flatMap((line, offset) =>
    /^[-+](?![-+])/.test(line) ? [offset] : []);
  for (const state of [preview, closed, once, full]) {
    expect(state.changes.flatMap(change => change.unified.map(entry => entry.offset))).toEqual(offsets);
  }
  const left = full.blocks.flatMap(block => block.left);
  const right = full.blocks.flatMap(block => block.right);
  expect(left.map(item => item.line.text)).toEqual(old);
  expect(right.map(item => item.line.text)).toEqual(next);
  expect(left.every((row, i) => row.line.oldLine === i + 1)).toBe(true);
  expect(right.every((row, i) => row.line.newLine === i + 1)).toBe(true);
  for (const text of ['line 35', 'line 122', 'line 133', 'line 245']) {
    expect(right[next.indexOf(text)].line.oldLine).toBe(old.indexOf(text) + 1);
  }
});

it('aligns a moved ignored blank even when the gap lengths match, and rejects unrelated sources', async () => {
  const old = Array.from({ length: 250 }, (_, i) => 'line ' + i);
  const next = old.slice();
  next[199] = 'real edit';
  old.splice(20, 0, '');
  next.splice(40, 0, '');
  const sample = gitSample(old, next);
  const read = (text: string) => filteredReader(async () => sample, path, sample.ignored, async () => data(text));
  const source = await read(sample.patch)(false);
  const full = buildComparison(path, sample.ignored, source, 'all');
  const right = full.blocks.flatMap(block => block.right);
  expect(right[25].line).toMatchObject({ oldLine: 27, newLine: 26, text: next[25] });
  expect(right[40].line.oldLine).toBeUndefined();
  expect(right[41].line.oldLine).toBe(42);
  const stale = { ...source, text: source.text!.replace('line 155', 'different') };
  expect(buildComparison(path, sample.ignored, stale).verified).toBe(false);
  await expect(read(sample.patch.replace('index ', 'index f'))(false)).rejects.toThrow('stalePreview');
  await expect(read(sample.patch.replace('+real edit', '+other'))(false)).rejects.toThrow('stalePreview');
  const clipped = filteredReader(async () => sample, path, sample.ignored,
    async () => ({ ...data(sample.patch), truncated: true }));
  await expect(clipped(false)).rejects.toThrow('sourceUnavailable');
});
