# Git workflows

Desktop local, desktop remote and Web use the shared Git panel. Native packages the same
phone view in an offline document with a scoped bridge. All repository mutations execute on
the computer that owns the project. Opening the Git panel does not contact GitHub, run
project scripts, publish branches or fetch remote changes.

## Start a Git project

Open the project picker and select **New Git project** below **New project**. Choose an empty
folder on the project computer, or enter the name of a new folder under an existing directory.

- **Create empty repository** initializes the selected folder on the branch you name.
  The default is `main`. You can work locally without signing in. To publish your first
  commit, open **Remotes**, add the URL of an existing remote repository and save it.
  Choose **Manage login** on that remote, then **Log in and save** with credentials
  that allow pushing. Review the destination in **Push** and publish the branch.
- **Clone repository** suggests a folder based on the repository name. Paste an HTTPS or
  SSH URL and select **Test connection**. Git first tries the project computer's credentials.
  Choose **Log in** to provide a username and access token or an SSH key path and passphrase.
  Keep passwords and tokens out of the URL. For SSH, check the first host fingerprint with
  the server administrator before trusting it. The private key stays on the project computer.
- Choose **GitHub** or **GitLab** to browse repositories. Enter a token with permission to
  list and read the repositories you need. For GitHub.com, Git Credential Manager on the
  project computer also supports browser authorization. Open the authorization page and
  enter the displayed code. Search the loaded repositories or load more, then select a
  repository, check the destination and choose **Clone repository**.

Select **Remember this repository’s login on the project computer** to reuse a login for
fetch and push in this checkout. The project computer stores it in its credential store and
uses it only for the matching remote URL. In **Remotes**, choose **Manage login** to test,
replace or forget it. Private submodules and separate push URLs may need their own credentials.
Signing out of the repository browser ends that session. Saved repository logins remain until
you remove them.

## Everyday work

- Open **Changes** and select files, or select only staged files. Review a file in unified
  or split mode. Choose whole blocks or individual added and removed lines. The selected
  patch drives the preview, AI message and commit. A partially staged file defaults to its
  staged content. Stage additional lines before including them alongside that content.
- With the commit message field empty, click **Generate with AI** or press Tab to create an
  editable draft. The configured AI receives the file names and diff for the checked files
  or lines. With no files checked, it uses the full change list, including untracked files.
  Generating a draft leaves the selection unchanged. Previewing and committing still require
  checked files. Turn off automatic generation to write or generate the draft before committing.
- Use **Commit options** for the author, sign-off, configured signing key, previous messages,
  repository template or amendment. The preview flags large files, whitespace, line endings,
  unfinished work, conflict markers and risky history changes. Press Ctrl/Cmd+Enter in the
  message field to commit, or Ctrl/Cmd+Alt+Enter to review a commit and push.
- Project checks are opt-in. The command and confirmation precede execution. Build, lint,
  tests and supported formatting actions operate on the checkout and may see unselected
  work. Results bind to the branch, HEAD, index, working files, untracked files and initialized
  submodules. A source change invalidates the previous result and selection. Formatting can
  change files across the project. It requires exclusive worktree admission.
- Right-click or hold a file to open its menu. A file action targets that file even if
  other checkboxes remain selected. Change lists group paths per checkout without modifying
  the index. Ignore a new file either locally or through the repository's .gitignore.
- **Delete file** also unstages a newly added file when Git confirms its working copy still
  matches the staged version. If you edited it after staging, the staged version remains
  available for commit. Staged changes to existing files and renames are also kept. The
  confirmation shows the effect for each staged file, including files in a collapsed folder.
  Files deleted earlier keep their previous staging state.
- **Stashes and shelves** saves the entire selected files. A Git stash records its own
  staging and working trees. The shared index may contain changes to other files. These
  are excluded from both stash trees. Use a stash for partially staged files. A shelf
  stores a named patch and can be renamed or removed. Restoring selected paths retains
  the original record. Use **Patches** for file or clipboard imports. The checked patch
  and target state must still match before applying it.
- After staging a deletion or rename, check whether a local file has appeared at the old
  path. An ignore rule can hide it from Git status. Move that file to a safe location
  before shelving, stashing or rolling back the change. Restoring a stash also checks for
  local files and staged paths that would be replaced by a file or directory.
- Git stashes and update backups are retained after application. An ordinal such as
  `stash@{0}` can be reassigned by another process. See [safe updates](git-safe-update.md)
  for inspecting and managing retained backups.
- **Worktrees** lists linked checkouts. Compare against a common base or another attempt.
  Review the base-relative patch before accepting files into the current checkout. Conflicting
  local edits are protected. Opening a worktree here switches the Git panel. To start a
  conversation there, choose the worktree under **Work location** in a new conversation.
  Removal requires an inactive, unlocked, clean linked checkout and preserves the branch.
  Pruning removes stale worktree records after confirmation.

## History and synchronization

Use the branch menu for branches, tags, remotes and directory mappings. A new repository
can be initialized in an existing directory. Cloning requires an empty destination and supports
shallow history. New remote addresses accept HTTPS or SSH, including SCP-style SSH.
Multiple push URLs require local configuration.

The toolbar can show totals across repositories. Confirm the actual repositories, source and
destination branches, commits and files in the transfer dialog. The outgoing preview uses
local tracking refs. Fetch to refresh those refs. Publication checks the configured push
endpoint and remote tip again and never forces a push. A new branch can set its upstream as
part of publication. A commit and push publishes required child commits before recording their
references in ancestors. If a later repository fails, prior commits remain intact.

Selecting an already staged submodule reference for a local commit records the staged commit ID.
If the child checkout points to a different commit, publishing that checkout cannot satisfy the
selected reference. Review and reconcile the two revisions before using **Commit and push**.
Changing the parent reference after preview also invalidates the submission.

Search in the history viewer by text, hash, author, branch, path or date. Use Ctrl/Cmd+F to
focus search, Alt+Enter for details and F2 to edit a commit message where allowed. Open the
menu on a commit to select a comparison base, then choose the other commit. Escape dismisses
an open menu first. From the file editor use Blame, line markers and selection history to
locate previous changes and navigate to the corresponding version.

History rewrites require a clean checkout and protect commits reachable from known remote
tracking refs and tags. Interactive replay operates on a linear suffix of up to 80 commits.
Undoing the tip keeps its changes staged. Before rewriting, Remote AI keeps the old tip
under `refs/remoteai/history/<uuid>`. Inspect backups with
`git for-each-ref refs/remoteai/history/`. An interrupted operation can be continued or
aborted. A rebase may also skip a commit. Resolve text conflicts in the three-way editor,
choose an entire side for binary data or reopen a resolution while the operation is pending.

**Pull requests** uses the host's authenticated GitHub CLI. The panel shows the published
source and base before creation. Reviews, inline comments, checkout and merge validate the
selected repository, pull request and reviewed revisions. After an unconfirmed network
result, refresh before attempting another write. The activity view is per panel and stores
operation summaries in memory, without file contents, tokens or commit messages.

## Transport and verification

The existing authenticated chat RPC adds `guiGitWorkflowV1`. The repository response advertises
`syncVersion: 1`. Local calls enter `codex_gui_git_tool` directly. The remote adapter accepts
typed staging, sync, timeline, workspace and project-check requests. New clients keep the
original Git methods for older hosts, disable selection-sensitive mixed commits on those
hosts and do not silently retry a new write as a legacy operation. Legacy task-review snapshots
retain their original command kinds. No HTTP routes were added.

The project picker uses `startProject`, `projectStatus` and `cancelProject` on the sync tool.
Only status requests are repeatable reads. On a lost connection, inspect the destination
before retrying. Project creation and in-app login require a host that supports these actions.
The Git panel retains the original init and system-credential clone requests for older hosts.

Hosts mark eligible changes with `unstageOnDelete`. Only a confirmation covering such a
change sends `deleteAndUnstageAdded` through the existing file action method. With an older
host or client, `delete` continues to remove only the working copy. The host checks the
selected versions again under the index lock and rejects a stale selection.

Run from the project root with the Web and Native checkouts present.

```sh
npm run check:boundaries
npm run check:i18n
npm run build:desktop
npm run check:web
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --all -- --check
cargo clippy --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib --test codex_switch_lib_tests -- -D warnings
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --test codex_switch_lib_tests -- codex_gui::git:: codex_gui::project_editor:: codex_gui::workspace_activity::
```

From `apps/desktop`, use the repository browser wrapper and bundled Chromium.

```sh
node ../../scripts/test-playwright.mjs --config scripts/playwright.chat.config.ts git-workflows.pw.ts git-sync.pw.ts git-staging.pw.ts git-timeline.pw.ts git-pr-target.pw.ts
node ../../scripts/test-playwright.mjs --config scripts/playwright.git-update.config.ts
node ../../scripts/test-playwright.mjs --config scripts/playwright.project-explorer.config.ts git-project.pw.ts
```

For Web and phone layouts, run `npm run test:browser -- --config scripts/playwright.mobile-project-picker.config.ts`
from `apps/web`. To exercise private remotes, run `python scripts/test-git-project.py <test-binary>`
from `apps/desktop` with the compiled `codex_switch_lib_tests` executable. The script uses
Python 3.11 or later with asyncssh, bcrypt and cryptography. It starts disposable loopback
HTTPS and SSH servers and uses test accounts for the repository lists, clone, fetch and push.
It also creates a project in an empty folder and checks that its first push needs a login,
sets the upstream when authenticated and requires credentials again after forgetting the login.

For deletion and safe update checks in desktop and mobile Web, run
`node scripts/run.mjs playwright --config scripts/playwright.git-update.config.ts` from `apps/web`.

The browser fixtures use in-memory transports. Rust tests use disposable Git repositories
and local remotes. The Android application fixture and mobile checks are described in
[Native Git verification](../apps/native/e2e/GIT.md).
