import type { GitClient, GitCommit } from '../../../shared/remote-chat/gitTypes';

// Page one ends between the two ends of a long edge. The topic rejoins develop much earlier.
const PAGE_SIZE = 41;
const COUNT = 68;
const parents: Record<number, number[]> = {
  0: [6, 1], 1: [2, 3], 2: [4], 5: [11], 6: [8], 7: [23], 10: [44, 11], 43: [45],
};
const refs: Record<number, string[]> = {
  0: ['origin/staging'],
  1: ['HEAD -> develop', 'tag: v2.1.1', 'tag: v2.1.0', 'origin/develop'],
  7: ['origin/fix/toolbar', 'fix/toolbar'],
  23: Array.from({ length: 36 }, (_, index) => 'tag: v2.0.' + index),
};
const subjects: Record<number, string> = {
  0: 'Merge develop into staging', 1: 'Merge toolbar changes', 2: '调整工具栏图标',
  3: '更新搜索结果', 7: '修复工具栏间距', 10: 'Merge release into staging', 44: 'Merge navigation updates',
};
const hash = (index: number) => (0xabc00000 + index).toString(16).padEnd(40, '0');

function entry(_: unknown, index: number): GitCommit {
  const ids = index === COUNT - 1 ? [] : parents[index] ?? [index + 1];
  const time = Date.UTC(2026, 9, 20, 10) - index * 3600_000;
  return {
    hash: hash(index), parents: ids.map(hash), refs: refs[index] ?? [],
    author: index % 2 ? 'Alex' : 'Alice', isMine: index === 2,
    subject: subjects[index] ?? `整理项目文件 ${COUNT - index}`,
    date: new Date(time - 1800_000).toISOString(), commitDate: new Date(time).toISOString(),
  };
}

function message(commit: GitCommit) {
  if (commit.hash === hash(1)) {
    const changes = Array.from({ length: 18 }, (_, i) => `- Update keyboard navigation in tools/panel-${i + 1}.ts`);
    return [commit.subject, '', 'Keep keyboard focus when switching tools.', '', ...changes].join('\n');
  }
  if (commit.hash === hash(0)) return commit.subject + '\n\nBring the latest toolbar changes into staging.';
  return commit.subject;
}

export function logFixture(client: GitClient) {
  const commits = Array.from({ length: COUNT }, entry);
  const changes = client.changes;
  const timeline = client.timeline;
  if (!timeline) throw new Error('The log fixture requires the timeline fixture');
  client.changes = async cwd => ({ ...await changes(cwd), head: hash(1), branch: 'develop', files: [] });
  client.history = async (_, skip) => ({
    commits: commits.slice(skip, skip + PAGE_SIZE), hasMore: skip + PAGE_SIZE < COUNT,
  });
  client.timeline = async (cwd, request) => {
    if (request.action === 'details') {
      const commit = commits.find(row => row.hash === request.commit);
      const branches = request.commit === hash(1)
        ? ['develop', 'origin/develop', 'release/' + 'navigation-'.repeat(10) + 'toolbar']
        : ['staging', 'origin/staging'];
      if (commit) return { kind: 'details', details: { commit, message: message(commit), branches } };
    }
    if (request.action === 'resolve') {
      const commit = commits.find(row => row.hash === request.target);
      if (commit) return { kind: 'resolved', commit };
    }
    return timeline(cwd, request);
  };
}
