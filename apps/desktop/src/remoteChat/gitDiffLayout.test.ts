import { expect, it } from 'vitest';
import { gitSample, shortLines } from '../../e2e/git-diff-sample';
import { pricing } from '../../e2e/git-folding-fixture';
import { openFold } from '../../../../shared/git/diff/folding';
import { DiffLayout } from '../../../../shared/git/diff/layout';
import { blockRows, buildComparison, editLine, type Side } from '../../../../shared/git/diff/model';

function panes(count: number) {
  const old = shortLines(count - 2);
  old[9] = 'first';
  old[count - 20] = 'last';
  const next = old.slice();
  next[count - 20] = 'final';
  next.splice(9, 1, 'changed', 'one', 'two');
  const sample = gitSample(old, next);
  const model = buildComparison('sample.js', sample.patch, sample);
  const pane = (side: Side) => new DiffLayout(model.blocks, side);
  return { left: pane('left'), right: pane('right'), unified: pane('unified'), model, sample };
}

it.each([10_000, 50_000, 100_000])('materializes only the visible slice of %i real Git rows', count => {
  const { left, right, unified, model, sample } = panes(count);
  expect(model.expanded).toBe(true);
  expect(model.blocks.length).toBeLessThan(20);
  expect(Math.max(...model.blocks.map(block => block.run?.count ?? 0))).toBeGreaterThan(count - 50);
  expect([left.total, right.total, unified.total]).toEqual([count - 2, count, count + 2]);
  for (const pane of [left, right, unified]) {
    const { start } = pane.changes[1];
    const { first, end, above, below } = pane.window(pane.top(start) - 250, 660);
    expect(first).toBeGreaterThan(count - 100);
    expect(end).toBe(pane.total);
    expect(below).toBe(0);
    expect(above).toBe(pane.top(first));
    const rows = pane.intersecting(first, end).flatMap(section => blockRows(section.block, pane.side,
      Math.max(0, first - section.start), Math.min(end, section.end) - section.start));
    expect(rows).toHaveLength(end - first);
    const target = rows[start - first];
    const added = pane === right;
    expect(target.offset).toBe(sample.patch.split('\n').indexOf(added ? '+final' : '-last'));
    expect(added ? target.line.newLine : target.line.oldLine).toBe(count - (added ? 17 : 19));
    expect(rows.at(-1)?.offset).toBe(-1);
  }
});

it('keeps the corresponding source row under the viewport center after resizing and wrapping', () => {
  const { left, right } = panes(10_000);
  left.resize(400, 24.5, 3);
  right.resize(400, 24.5, 3);
  const row = 5000;
  expect(left.measure(row - 5, 49)).toBe(true);
  expect(left.measure(row - 5, 49)).toBe(false);
  expect(left.measure(row, 73.5)).toBe(true);
  right.measure(row + 2, 49);
  const y = left.top(row) + 73.5 / 2;
  const target = right.top(row + 2) + 49 / 2;
  expect(left.rowAt(left.top(row))).toBe(row);
  expect(left.rowAt(left.top(row + 1) - .01)).toBe(row);
  expect(left.counterpart(y, right)).toBe(target);
  expect(right.counterpart(target, left)).toBe(y);
  expect(left.resize(400, 24.5, 3)).toBe(false);
  expect(left.resize(520, 24.5, 3)).toBe(true);
  expect(left.top(row + 1)).toBe((row + 1) * 24.5 + 3);
});

it('keeps gutters sized to source coordinates across folded, partially open and expanded panes', () => {
  const { model, sample } = panes(10_000);
  const preview = buildComparison('sample.js', sample.patch, { lines: sample.lines }, new Map());
  const first = preview.blocks.find(block => block.fold)!.fold!;
  const partial = buildComparison('sample.js', sample.patch, sample, openFold(new Map(), first.id));
  expect(preview.total).toBeLessThan(100);
  for (const { blocks } of [preview, partial, model]) {
    expect(new DiffLayout(blocks, 'left').digits).toBe(4);
    expect(new DiffLayout(blocks, 'right').digits).toBe(5);
    expect(new DiffLayout(blocks, 'unified').digits).toBe(5);
  }
});

it('opens the editable side of a pure deletion at its new boundary in folded and expanded views', () => {
  const old = Array.from({ length: 99_500 }, (_, index) => String(index));
  const next = old.slice();
  next.splice(99_450, 1);
  next.splice(7, 0, ...Array<string>(500).fill('inserted'));
  const sample = gitSample(old, next);
  for (const source of [undefined, { lines: sample.lines }, sample]) {
    const model = buildComparison('sample.js', sample.patch, source);
    const change = model.changes[1];
    expect(change.tone).toBe('deleted');
    expect(change.left[0].line.oldLine).toBe(99_451);
    expect(editLine(change)).toBe(99_951);
    expect(next[editLine(change) - 1]).toBe('99451');
  }
});

it('represents a pure insertion as a boundary opposite its visible block', () => {
  const model = buildComparison('sample.js', '@@ -1,2 +1,3 @@\n one\n+added\n two\n');
  const left = new DiffLayout(model.blocks, 'left');
  const right = new DiffLayout(model.blocks, 'right');
  expect(left.changes[0]).toMatchObject({ start: 1, end: 1 });
  expect(left.intersecting(1, 2)).toContain(left.changes[0]);
  expect(right.counterpart((right.top(1) + right.top(2)) / 2, left)).toBe(left.top(1));
  expect(left.counterpart(left.top(1), right)).toBe(right.top(2));
});

it('indexes the visible change boundaries at both ends of a dense patch', () => {
  const old = Array.from({ length: 6_000 }, (_, i) => 'row ' + i);
  const next = old.map((text, i) => i % 2 ? text : 'edit ' + i);
  const sample = gitSample(old, next);
  const model = buildComparison('sample.js', sample.patch, sample);
  expect(model.changes).toHaveLength(3_000);
  for (const side of ['left', 'right', 'unified'] as const) {
    const layout = new DiffLayout(model.blocks, side);
    const visible = (scroll: number) => {
      const { first, end } = layout.window(scroll, 660);
      return layout.intersecting(first, end).filter(section => section.block.change !== undefined);
    };
    const start = visible(0);
    const tail = visible(layout.top(layout.total));
    expect(start[0]).toBe(layout.changes[0]);
    expect(tail.at(-1)).toBe(layout.changes.at(-1));
    expect(start.length + tail.length).toBeLessThan(50);
    expect(tail[0].block.change).toBeGreaterThan(2_970);
  }
});

it('anchors a fully opened lazy fold to its first revealed source line after padding earlier folds', () => {
  const { path, patch, lines, source } = pricing;
  const preview = buildComparison(path, patch, { lines }, new Map());
  const fold = preview.blocks.flatMap(block => block.fold ? [block.fold] : [])[2];
  const expanded = buildComparison(path, patch, { lines, text: source }, openFold(new Map(), fold.id, true));
  for (const side of ['left', 'right', 'unified'] as const) {
    const layout = new DiffLayout(expanded.blocks, side);
    const anchor = layout.foldAnchor(fold)!;
    expect(anchor).toBeGreaterThan(new DiffLayout(preview.blocks, side).folds.get(fold.id)!.start);
    const [{ block, start }] = layout.intersecting(anchor, anchor + 1);
    const [row] = blockRows(block, side, anchor - start, anchor - start + 1);
    expect(row.line).toMatchObject({ oldLine: fold.oldStart, newLine: fold.newStart });
  }
});
