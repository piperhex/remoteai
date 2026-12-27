//! git stash push with a pathspec still includes *other* staged files in its index parent.
//! Build each of Git's three trees from explicit paths and publish a normal Git stash by OID.
use super::super::{
    changes, check_head, commit::IndexTransaction, commit_files, file_actions, patch, GitError,
    Response, Result, LINK_ERROR, STALE, WRITE_ERROR,
};
use super::Input;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    process::{Command, Stdio},
};

struct Plan {
    all: Vec<String>,
    index: Vec<String>,
    working: Vec<String>,
    untracked: Vec<String>,
}

fn plan(root: &Path, input: &Input) -> Result<Plan> {
    let all = patch::selected(root, &input.head, &input.files)?;
    let by_path: HashSet<_> = all.iter().map(String::as_str).collect();
    let state = changes::read(root)?;
    let mut entries = HashMap::new();
    for file in &state.files {
        if by_path.contains(file.path.as_str())
            && entries.insert(file.path.as_str(), file).is_some()
        {
            // A tracked deletion and a newly created file of the same name are different selections.
            return Err(STALE);
        }
    }
    let mut index = Vec::new();
    let mut working = Vec::new();
    let mut untracked = Vec::new();
    for path in &all {
        file_actions::validate_file(root, path)?;
        if root
            .join(path)
            .symlink_metadata()
            .is_ok_and(|meta| !meta.is_file())
        {
            return Err(LINK_ERROR);
        }
        match entries.get(path.as_str()) {
            Some(item) if item.status == "??" => untracked.push(path.clone()),
            Some(item) => {
                if !item.status.starts_with(' ') {
                    index.push(path.clone());
                }
                if !item.status.ends_with(' ') {
                    working.push(path.clone());
                }
            }
            None => index.push(path.clone()), // source of a staged rename
        }
    }
    if !input.include_untracked && !untracked.is_empty() {
        return Err(GitError::Workspace("client.gitExtras.includeNew"));
    }
    Ok(Plan {
        all,
        index,
        working,
        untracked,
    })
}

fn run(cmd: &mut Command) -> Result<()> {
    if !cmd.status().map_err(|_| WRITE_ERROR)?.success() {
        return Err(WRITE_ERROR);
    }
    Ok(())
}

fn oid(cmd: &mut Command) -> Result<String> {
    let output = cmd
        .stdout(Stdio::piped())
        .output()
        .map_err(|_| WRITE_ERROR)?;
    if !output.status.success() {
        return Err(WRITE_ERROR);
    }
    let value = std::str::from_utf8(&output.stdout)
        .map_err(|_| STALE)?
        .trim();
    commit_files::validate_commit(value)?;
    Ok(value.to_owned())
}

fn paths(cmd: &mut Command, tx: &IndexTransaction, selected: &[String]) -> Result<()> {
    if selected.is_empty() {
        return Ok(());
    }
    run(cmd
        .args(["--pathspec-file-nul", "--pathspec-from-file"])
        .arg(tx.pathspec(selected)?))
}

fn tree_commit(mut cmd: Command, tree: &str, parents: &[&str], name: &str) -> Result<String> {
    // A stash commit is a private snapshot. Like git stash, it never launches a signing prompt.
    cmd.args(["-c", "commit.gpgsign=false", "commit-tree", tree]);
    for parent in parents {
        cmd.args(["-p", parent]);
    }
    oid(cmd.args(["-m", name]))
}

fn build(root: &Path, tx: &IndexTransaction, plan: &Plan, input: &Input) -> Result<String> {
    let scratch = tempfile::tempdir_in(tx.directory()?).map_err(|_| WRITE_ERROR)?;
    let git = || {
        let mut command = tx.command(root);
        command.env("GIT_INDEX_FILE", scratch.path().join("index"));
        command
    };
    run(git().args(["read-tree", &input.head]))?;
    if !plan.index.is_empty() {
        let original = oid(tx.command(root).arg("write-tree"))?;
        paths(
            git().args(["restore", "--staged", "--source", &original]),
            tx,
            &plan.index,
        )?;
    }
    let index_tree = oid(git().arg("write-tree"))?;
    let staged = tree_commit(git(), &index_tree, &[&input.head], &input.name)?;
    paths(git().args(["add", "-A"]), tx, &plan.working)?;
    let worktree = oid(git().arg("write-tree"))?;
    let mut parents = vec![input.head.as_str(), staged.as_str()];
    let extra;
    if !plan.untracked.is_empty() {
        run(git().args(["read-tree", "--empty"]))?;
        paths(git().args(["add", "-A"]), tx, &plan.untracked)?;
        let tree = oid(git().arg("write-tree"))?;
        extra = tree_commit(git(), &tree, &[], &input.name)?;
        parents.push(&extra);
    }
    tree_commit(git(), &worktree, &parents, &input.name)
}

pub(super) fn store(root: &Path, input: Input) -> Result<Response> {
    let tx = IndexTransaction::new(root)?;
    let selected = plan(root, &input)?;
    let stash = build(root, &tx, &selected, &input)?;
    if patch::selected(root, &input.head, &input.files)? != selected.all {
        return Err(STALE);
    }
    tx.verify()?;
    run(tx
        .command(root)
        .args(["stash", "store", "-m", &input.name, &stash]))?;
    // A failed or interrupted restore retains the published stash. Never drop by ordinal.
    check_head(root, &input.head)?;
    patch::selected(root, &input.head, &input.files)?;
    tx.verify()?;
    if input.keep_index {
        paths(
            tx.command(root).args(["restore", "--worktree"]),
            &tx,
            &selected.working,
        )?;
        file_actions::remove_files(root, &selected.untracked)?;
    } else {
        file_actions::rollback(&tx, root, Some(&input.head), &selected.all)?;
    }
    Ok(Response::Done)
}
