# Safe Git Pull and Update

Pull and Update share Merge/Rebase selection and preserve local edits. Fetch happens first without
changing the worktree; branch, HEAD and operation state are rechecked before integrating the pinned
fetched commit. Failures in the fetch phase leave local files and the index untouched.

Before integrating, the host checks whether incoming files would overwrite ignored local content.
It also checks for files left on disk at staged deletion and rename sources. If an ignored file
blocks restoration before it begins, move the local file somewhere safe and retry the saved restore.
Once restoration has started, inspect the backup before acknowledging the result.

## Saving and restoring

- Tracked, unstaged edits use Git's native `--autostash` when supported. A separate safety snapshot is
  pinned before integration, so recovery does not depend on parsing Git's terminal output.
- Staged changes, mixed staged/unstaged files and untracked files use `git stash push --include-untracked`
  followed by `git stash apply --index <object-id>`. This preserves the index as well as file contents.
- Capability detection reads command help before mutation. An unsupported native option selects explicit
  stashing; it never retries an integration that might already have run.
- Successful explicit restoration retains both the stash and its safety reference; only the pending
  recovery record is cleared. Native autostash safety references are removed using their stable name
  and expected object ID after successful restoration. Existing stashes remain.
- All commands remain under the existing workspace mutation guard and execute on a blocking worker,
  outside the Windows UI thread. The active Git view subscribes to repository, changes and history
  snapshots from the host. It renews subscriptions after an operation and supports manual refresh.
  An older host can supply a one-time read when subscriptions are unavailable.

## Task activity after a restart

An active conversation can include an older interrupted turn marked as running in its history.
Only the latest turn in an active conversation can restore file ownership. Idle or unloaded
conversations release reservations inferred from history. A confirmed start stays protected until
its completion or the end of its session. Pending submissions and active goals retain their own
reservations.

## Conflicts and interrupted operations

An unsuccessful Merge/Rebase remains available in the existing conflict editor. Continue completes
the integration and restores the saved edits. Unmerged files after native autostash count as a restoration
failure even when Git exits with status zero. A changed stash reference also flags native restoration
failures that leave no unmerged index entries, including index-lock failures. Restoration conflicts use the same editor, with labels
for the updated version and saved local changes.

The per-worktree recovery record is stored at `git rev-parse --git-path remoteai-update.json`.
Backups are pinned under `refs/remoteai/update/<uuid>`; explicit stashes and their pins remain even
after restoration succeeds. Restoration failures and ambiguous interruptions never remove the backup.
The record is written before applying a stash, preventing automatic reapplication after a process stops
mid-restore. Acknowledging a reviewed recovery clears the pending operation but retains its backup.

The UI provides the exact backup object ID and inspection command. To locate retained safety copies:

```sh
git for-each-ref --format='%(refname) %(objectname)' refs/remoteai/update/
git stash list
git stash show --include-untracked --patch <object-id>
```

Explicit backups currently accumulate intentionally. Automatic stash deletion is disabled because
`refs/stash` is shared across processes and linked worktrees: a `stash@{n}` found by object ID can point
to somebody else's entry by the time `stash drop` runs. Rechecking the ID or holding an application-only
mutex does not close that race. A future cleanup implementation must verify the entry's identity and
remove it atomically under Git's shared ref/reflog locking protocol, with cross-process regression tests.
Until then, review retained backups and pause other stash writers before manually removing any entry.

If recovery must be repeated, inspect the current files first. Apply the full backup in a separate,
clean worktree to avoid duplicating changes already restored in the original worktree:

```sh
git stash apply --index <object-id>
```

Untracked name collisions retain the remote file and the backup's untracked content. They can require
manual recovery because Git does not represent those collisions as normal unmerged index entries.

## Submodule updates

The project updates child repositories before their parent. If the only changes are unstaged
submodule revisions, Pull and Update can fast-forward the parent when every changed child is clean
and matches the fetched parent commit exactly. Both strategies advance the parent without stashing
or checking out files in the children. Staged references, mismatched revisions, divergent parents
and other local changes alongside changed references still require reconciliation. Git stash cannot
reliably preserve nested worktrees.

## Verification

Rust Git tests use temporary offline remote/local repositories and cover Merge/Rebase, both actions,
staged/unstaged/untracked changes, renames/deletions, existing stashes, network failures, integration
continuation, native restoration conflicts, untracked collisions and interrupted restoration. Backup
tests also cover ordinal movement and separate Git processes pushing/dropping stashes in a linked
worktree while restoration is finalized, asserting the remaining entries and safety pins by object ID.

The shared UI and local/remote adapters have unit tests. Playwright fixtures run the actual Git components
and host themes with a controlled transport, covering desktop local, desktop remote and standalone Web
at default and enlarged font preferences, in light/dark modes. Screenshots cover dirty confirmation,
in-progress updates, completion, recovery guidance and the conflict editor. Backend Git behavior is
verified separately from these transport-controlled UI fixtures.
