import { expect, it } from 'vitest';
import { buildComparison as compare, wordRanges } from '../../../../shared/git/diff/model';

const path = 'src/config.ts';

it('highlights a complete changed number, keeping separators and unchanged text intact', () => {
  for (const [a, b] of [['3000', '8080'], ['8080', '3000'], ['50001', '50002'], ['1203456', '3203458']]) {
    expect(wordRanges('port: ' + a + ',', 'port: ' + b + ',')).toEqual([{ from: 6, to: 6 + a.length }]);
  }
  expect(wordRanges('no changes', 'no changes')).toEqual([]);
  expect(wordRanges('a'.repeat(4000), 'b')).toBeUndefined();
});

const patch = [
  'diff --git a/src/config.ts b/src/config.ts', '--- a/src/config.ts', '+++ b/src/config.ts',
  '@@ -2,4 +2,3 @@', ' config:', '-  port: 3000', '+  port: 8080', '   trace: true', '-  debug: true',
  '@@ -9,2 +8,3 @@', '   log: true', '+  notify: true', ' }', '',
].join('\n');
const source = [
  'export default {', 'config:', '  port: 8080', '  trace: true', '  path: "/",',
  '  ssl: true', '  start: true', '  log: true', '  notify: true', '}', 'run()', '',
].join('\r\n');

it('navigates each contiguous edit while keeping original zero-based patch offsets for the host', () => {
  const model = compare(path, patch);
  expect(model.changes.map(block => block.tone)).toEqual(['modified', 'deleted', 'inserted']);
  expect(model.changes.map(block => block.unified.map(entry => entry.offset))).toEqual([[5, 6], [8], [11]]);
  expect(model.changes[0].left[0].line).toMatchObject({ oldLine: 3, text: '  port: 3000' });
  expect(model.changes[0].right[0].peer).toBe(model.changes[0].left[0].line);
  expect(model.changes[1].right).toHaveLength(0);
  expect(model.changes[2].left).toHaveLength(0);
  expect(model.blocks.filter(block => block.gap).map(block => block.gap)).toEqual(['1', '5 … 7']);
  expect(model).toMatchObject({ added: 2, removed: 2, hasGaps: true, expanded: false });
});

it('expands only verified source, preserving true line numbers and original offsets through several hunks', () => {
  const model = compare(path, patch, source);
  expect(model.expanded).toBe(true);
  const right = model.blocks.flatMap(block => block.right);
  const left = model.blocks.flatMap(block => block.left);
  expect(right.map(entry => entry.line.text).join('\r\n') + '\r\n').toBe(source);
  expect(right[5].line).toEqual({ kind: 'context', text: '  ssl: true', oldLine: 7, newLine: 6 });
  expect(left[4]).toMatchObject({ line: { oldLine: 5, text: '  debug: true' }, offset: 8 });
  expect(right[8]).toMatchObject({ line: { newLine: 9, text: '  notify: true' }, offset: 11 });
  expect(left.at(-1)?.line).toMatchObject({ text: 'run()', oldLine: 11, newLine: 11 });
  expect(model.changes.map(block => block.unified.map(entry => entry.offset))).toEqual([[5, 6], [8], [11]]);
});

it('keeps just the patch when the file changed, context cannot align or the source is too large', () => {
  for (const value of ['', source.replace('8080', '80'), source.replace('  log:', ' log:'),
    source + 'a\n'.repeat(20_001)]) {
    expect(compare(path, patch, value)).toEqual(compare(path, patch));
  }
  expect(compare(path, patch.replace('-9,2', '-7,2'), source).expanded).toBe(false);
  expect(compare(path, '@@ @@\n-a\n+b', 'b\n').expanded).toBe(false);
});

it('does not invent opposite-side rows for whole files, additions, deletions or zero-context hunks', () => {
  const create = compare(path, '@@ -0,0 +1,2 @@\n+one\n+two\n', 'one\ntwo\n');
  expect(create.expanded).toBe(true);
  expect(create.changes[0].left).toEqual([]);
  expect(create.changes[0].right[1].line.newLine).toBe(2);
  const remove = compare(path, '@@ -1,2 +0,0 @@\n-one\n-two\n', '');
  expect(remove.expanded).toBe(true);
  expect(remove.changes[0].right).toEqual([]);
  expect(remove.changes[0].left[1].line.oldLine).toBe(2);
  const insert = compare(path, '@@ -2,0 +3 @@\n+three\n', 'one\ntwo\nthree\nfour\n');
  expect(insert.blocks.flatMap(block => block.left).map(item => item.line.text)).toEqual(['one', 'two', 'four']);
  expect(insert.blocks.at(-1)?.left[0].line.oldLine).toBe(3);
});

it('retains meaningful spaces, empty lines and no-newline markers without shifting selection', () => {
  const note = '\\ No newline at end of file';
  const model = compare(path, ['@@ -1 +1,2 @@', '-x', note, '+x ', '+', note].join('\n'));
  expect(model.changes).toHaveLength(1);
  expect(model.changes[0].unified.map(entry => entry.offset)).toEqual([1, 3, 4]);
  expect(model.changes[0].right.map(entry => entry.line.text)).toEqual(['x ', '']);
  expect(model.notes).toContain(note);
});

it('does not parse binary descriptions, metadata or empty diff responses as code', () => {
  for (const text of ['', 'Binary files a/image and b/image differ\n', 'old mode 100644\nnew mode 100755']) {
    expect(compare(path, text)).toMatchObject({ total: 0, changes: [], blocks: [], added: 0, removed: 0 });
  }
});
