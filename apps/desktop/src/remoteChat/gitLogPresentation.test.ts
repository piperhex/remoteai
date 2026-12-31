import { describe, expect, it } from 'vitest';
import { logReferences } from '../../../../shared/git/timeline/logReferences';
import { gitGraph, GRAPH_LANE_WIDTH, GRAPH_ROW_HEIGHT, hasHead } from '../../../../shared/remote-chat/gitGraph';
import type { GitCommit } from '../../../../shared/remote-chat/gitTypes';

function commit(row: number, parents: number[] = [], refs: string[] = []): GitCommit {
  return { hash: String(row), parents: parents.map(String), refs, author: 'Test', date: '', subject: '' };
}

function topic(end: number) {
  return Array.from({ length: end + 1 }, (_, index) => {
    if (!index) return commit(index, [end], ['origin/topic']);
    if (index === end) return commit(index);
    return commit(index, [index + 1], index === 1 ? ['HEAD -> main'] : []);
  });
}

describe('commit graph', () => {
  it('puts HEAD on the left even when the latest commit is a remote merge, and releases finished lanes', () => {
    const commits = [
      commit(0, [6, 1], ['origin/staging']), commit(1, [2, 3], ['HEAD -> develop']),
      commit(2, [4]), commit(3, [4]), commit(4, [5]), commit(5, [11]),
      commit(6, [8]), commit(7, [13], ['topic']), commit(8, [9]), commit(9, [10]),
      commit(10, [14, 11]), commit(11, [12]), commit(12, [13]), commit(13, [14]), commit(14),
    ];
    const { rows } = gitGraph(commits);
    expect(rows.map(row => row.x / GRAPH_LANE_WIDTH - .5)).toEqual([0, 0, 0, 1, 0, 0, 1, 2, 1, 1, 1, 0, 0, 0, 0]);
    expect(rows.filter(row => row.current).map(row => row.commit.hash))
      .toEqual(['1', '2', '3', '4', '5', '11', '12', '13', '14']);
    expect(new Set(rows.map(row => row.width)).size).toBe(1);
    expect(rows[0].color).toBe(rows[10].color);
    expect(rows[0].color).not.toBe(rows[1].color);
    expect(rows[0].lines.every(line => line.y1 > 0)).toBe(true);
    expect(rows.at(-1)?.lines.every(line => line.y2 < GRAPH_ROW_HEIGHT)).toBe(true);
    rows.slice(1).forEach(({ lines }, previous) => {
      const outgoing = rows[previous].lines.filter(line => line.y2 === GRAPH_ROW_HEIGHT);
      const incoming = lines.filter(line => line.y1 === 0);
      expect(incoming.map(line => [line.x1, line.color])).toEqual(outgoing.map(line => [line.x2, line.color]));
    });
  });

  it('gives each end of a long edge the opposite commit and keeps the path available on demand', () => {
    const commits = topic(31);
    const { rows } = gitGraph(commits);
    expect(rows.flatMap(row => row.arrows)).toMatchObject([{ up: false, target: '31' }, { up: true, target: '0' }]);
    expect(rows[1].arrows[0].color).toBe(rows[0].color);
    expect(rows[30].arrows[0].color).toBe(rows[0].color);
    expect(rows[15].lines).toHaveLength(2);
    const expanded = gitGraph(commits, { longEdges: true });
    expect(expanded.rows.flatMap(row => row.arrows)).toHaveLength(0);
    expect(expanded.rows[15].lines).toHaveLength(4);
    expect(gitGraph(topic(30)).rows.flatMap(row => row.arrows)).toHaveLength(0);
  });

  it('retains off-page destinations, suppressing continuations for filtered-out parents', () => {
    const commits = topic(42).slice(0, 36);
    expect(gitGraph(commits).rows.flatMap(row => row.arrows)).toMatchObject([{ up: false, target: '42' }]);
    const filtered = gitGraph(commits, { pendingParents: false });
    expect(filtered.rows[0].lines).toEqual([]);
    expect(filtered.rows.flatMap(row => row.arrows)).toHaveLength(0);
  });

  it('respects repository boundaries, hidden first parents and explicit branch membership from search', () => {
    const commits = [
      { ...commit(1, [10, 3], ['HEAD -> main']), repository: 'one' },
      { ...commit(3), repository: 'two' },
      { ...commit(3), repository: 'one', onCurrentBranch: false },
    ];
    const { rows } = gitGraph(commits, { pendingParents: false });
    expect(rows[1].lines.every(line => line.x1 !== rows[1].x)).toBe(true);
    expect(rows[2].current).toBe(false);
    expect(rows[2].color).not.toBe(rows[0].color);
    expect(rows[0].lines[0].color).toBe(rows[2].color);
  });
});

describe('log labels', () => {
  const compact = { compactRefs: true, tagNames: false };
  const refs = commit(1, [], ['tag: v2', 'origin/HEAD', 'origin/develop', 'tag: v1', 'HEAD -> develop']);
  it('pairs local and remote branches and stacks the HEAD marker in front of both tags', () => {
    const result = logReferences(refs, ['origin'], compact);
    expect(result.labels).toEqual([{ name: 'origin & develop', icons: ['tag', 'tag', 'remote', 'local', 'head'] }]);
    expect(result.refs.map(ref => ref.name)).toEqual(['develop', 'origin/develop', 'v2', 'v1']);
    expect(logReferences(refs, ['origin'], { ...compact, tagNames: true }).labels[0].name)
      .toBe('origin & develop, v2');
    expect(logReferences(refs, ['origin'], { compactRefs: false, tagNames: true }).labels.map(label => label.name))
      .toEqual(['develop', 'origin/develop', 'v2', 'v1']);
  });

  it('does not infer a remote from a local slash, or combine a partial suffix or detached HEAD', () => {
    const nested = commit(1, [], ['origin/feature/a', 'a']);
    expect(logReferences(nested, ['origin'], compact).labels[0].name).toBe('a');
    const typed: GitCommit = { ...nested, decorations: [
      { kind: 'remote', name: 'origin/feature/a' }, { kind: 'local', name: 'feature/a' },
    ] };
    expect(logReferences(typed, [], compact).labels[0].name).toBe('origin & feature/a');
    const detached = commit(1, [], ['HEAD', 'origin/HEAD']);
    expect(logReferences(detached, ['origin'], compact).labels).toEqual([{ icons: ['head'], name: 'HEAD' }]);
    expect(hasHead(detached)).toBe(true);
    expect(hasHead(commit(1, [], ['HEAD-release']))).toBe(false);
    expect(logReferences(commit(2, [], ['tag: v2']), [], compact).labels).toEqual([{ icons: ['tag'], name: '' }]);
  });
});
