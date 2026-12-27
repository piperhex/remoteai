import { describe, expect, it } from 'vitest';
import { creationSource, lineKey, reviewKey, reviewRows, targetOf } from '../../../../shared/git/workspace/prModel';
import { gitWorkflowRead, GIT_WORKFLOW } from '../../../../shared/remote-chat/gitExtras/protocol';
import type { GitPrSummary } from '../../../../shared/remote-chat/gitExtras/workspace';

const summary: GitPrSummary = {
  number: 42, headRefOid: 'a'.repeat(40), url: 'https://github.com/team/repo/pull/42',
  baseRefName: 'main', baseRefOid: 'b'.repeat(40), headRefName: 'topic',
  title: 'example', author: null, isDraft: false, state: 'OPEN',
};

describe('Git pull request identity', () => {
  it('pins the original host, repository and both sides even for same-SHA retargets', () => {
    expect(targetOf(summary)).toEqual({
      number: 42, oid: summary.headRefOid, url: summary.url, base: 'main', baseOid: summary.baseRefOid,
    });
    const key = reviewKey(summary);
    for (const changed of [{ number: 43 }, { url: 'https://github.com/org/other/pull/42' },
      { headRefOid: 'c'.repeat(40) }, { baseRefName: 'release' }, { baseRefOid: 'd'.repeat(40) }]) {
      expect(reviewKey({ ...summary, ...changed })).not.toBe(key);
    }
    expect(reviewKey({ ...summary, title: 'renamed' })).toBe(key);
  });

  it('keeps drafts on distinct changed lines and historical sides', () => {
    const patch = '@@ -9 +9 @@\n-old\n+new\n@@ -35,0 +36,2 @@\n+one\n+two\n';
    const rows = reviewRows(patch, 'src/app.ts').flatMap(row => row.line ?? []);
    expect(rows).toEqual([
      { path: 'src/app.ts', line: 9, side: 'LEFT' },
      { path: 'src/app.ts', line: 9, side: 'RIGHT' },
      { path: 'src/app.ts', line: 36, side: 'RIGHT' },
      { path: 'src/app.ts', line: 37, side: 'RIGHT' },
    ]);
    expect(new Set(rows.map(lineKey)).size).toEqual(4);
    expect(lineKey(rows[0])).not.toBe(lineKey({ ...rows[0], path: 'another.ts' }));
    expect(lineKey(rows[0])).not.toEqual(lineKey(undefined));
  });

  it('previews the published branch rather than the differently named local branch', () => {
    expect(creationSource({ branch: 'local', head: summary.headRefOid, remote: 'origin',
      source: 'published/feature', sourceRepo: 'fork/team', base: 'main', url: 'https://github.com/team/repo' }))
      .toBe('fork/team:published/feature');
    const read = (action: string) => gitWorkflowRead({ operation: GIT_WORKFLOW, tool: 'workspace', request: { action } });
    expect(read('prCreateTarget')).toBe(true);
    for (const action of ['prReview', 'newPr', 'prCheckout', 'prMerge']) expect(read(action)).toBe(false);
  });
});
