//! Recompute a literal-path patch on the host before interpreting any submitted offsets.
use super::{
    changes::Change, file_actions, history, source, GitError, Part, Response, Result, Scope,
};
use sha2::{Digest, Sha256};
use std::path::Path;

const MAX_DIFF_BYTES: u64 = 256 * 1024;
const MAX_BASE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PATCH_LINES: usize = 12_000;
const UNSUPPORTED: GitError = GitError::Staging("client.gitStaging.cannotSplit");

pub(super) struct Patch {
    pub text: String,
    digest: String,
    truncated: bool,
    header: Option<Header>,
}

struct Header {
    base: String,
    mode: String,
    addition: bool,
    deletion: bool,
}

pub(super) struct Materialized {
    pub text: String,
    pub mode: String,
    pub remove: bool,
}

pub(super) fn read(root: &Path, file: &Change, scope: Scope, ignore: bool) -> Result<Response> {
    let patch = generate(root, file, scope, ignore)?;
    Ok(Response::Diff {
        can_split: patch.header.is_some(),
        text: patch.text,
        digest: patch.digest,
        truncated: patch.truncated,
        can_edit: source::can_edit(root, file),
    })
}

fn generate(root: &Path, file: &Change, scope: Scope, ignore: bool) -> Result<Patch> {
    let status = file.status.as_bytes();
    if file.submodule || !matches!(status, [_, _]) {
        return Err(GitError::File);
    }
    file_actions::validate_file(root, &file.path)?;
    let code = match scope {
        Scope::Staged if file.status != "??" => status[0],
        Scope::Unstaged => status[1],
        _ => return Err(GitError::Changed),
    };
    if code == b' ' {
        return Err(GitError::Changed);
    }
    let (bytes, truncated) = raw_diff(root, file, scope, ignore)?;
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let text = String::from_utf8_lossy(&bytes);
    let header = if !ignore
        && !truncated
        && matches!(text, std::borrow::Cow::Borrowed(_))
        && matches!(code, b'M' | b'A' | b'D' | b'?' | b'R')
    {
        parse_header(&text)
    } else {
        None
    };
    Ok(Patch {
        text: text.into_owned(),
        digest,
        truncated,
        header,
    })
}

fn raw_diff(root: &Path, file: &Change, scope: Scope, ignore: bool) -> Result<(Vec<u8>, bool)> {
    let mut args = vec![
        "-c",
        "core.quotePath=false",
        "--no-pager",
        "diff",
        "--full-index",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-relative",
        "--no-renames",
        "--unified=3",
        "--diff-algorithm=myers",
        "--output-indicator-new=+",
        "--output-indicator-old=-",
        "--output-indicator-context= ",
    ];
    if ignore {
        args.extend(["--ignore-all-space", "--ignore-blank-lines"]);
    }
    if file.status == "??" {
        args.extend(["--no-index", "--", "/dev/null", &file.path]);
    } else {
        if scope == Scope::Staged {
            args.push("--cached");
        }
        let rename = scope == Scope::Staged && file.status.starts_with('R');
        if rename {
            args.push("--find-renames");
        }
        args.extend(["--", &file.path]);
        if rename {
            args.extend(file.original_path.as_deref());
        }
    }
    history::bounded(root, &args, MAX_DIFF_BYTES)
}

fn parse_header(text: &str) -> Option<Header> {
    if text.lines().count() > MAX_PATCH_LINES
        || text
            .lines()
            .filter(|line| line.starts_with("diff --git "))
            .count()
            != 1
    {
        return None;
    }
    let (meta, _) = text.split_once("\n@@ -")?;
    let index = meta.lines().find_map(|line| line.strip_prefix("index "))?;
    let (base, rest) = index.split_once("..")?;
    let mut fields = rest.split_whitespace();
    let new = fields.next()?;
    if !matches!(base.len(), 40 | 64)
        || new.len() != base.len()
        || !base
            .bytes()
            .chain(new.bytes())
            .all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let mode = fields.next().or_else(|| {
        meta.lines().find_map(|line| {
            line.strip_prefix("new file mode ")
                .or_else(|| line.strip_prefix("deleted file mode "))
        })
    })?;
    if !matches!(mode, "100644" | "100755") {
        return None;
    }
    Some(Header {
        mode: mode.to_owned(),
        base: base.to_owned(),
        addition: base.bytes().all(|b| b == b'0'),
        deletion: new.bytes().all(|b| b == b'0'),
    })
}

fn base_text(root: &Path, header: &Header) -> Result<String> {
    if header.addition {
        return Ok(String::new());
    }
    let (base, truncated) =
        history::bounded(root, &["cat-file", "blob", &header.base], MAX_BASE_BYTES)?;
    if truncated || base.contains(&0) {
        return Err(UNSUPPORTED);
    }
    String::from_utf8(base).map_err(|_| UNSUPPORTED)
}

fn verified(
    root: &Path,
    file: &Change,
    scope: Scope,
    part: &Part,
) -> Result<(String, String, Header)> {
    let patch = generate(root, file, scope, false)?;
    if part.digest != patch.digest {
        return Err(GitError::Changed);
    }
    if part.lines.is_empty() || part.lines.len() > MAX_PATCH_LINES {
        return Err(GitError::Selection);
    }
    let header = patch.header.ok_or(UNSUPPORTED)?;
    let original = base_text(root, &header)?;
    Ok((original, patch.text, header))
}

pub(super) fn reviewed_text(
    root: &Path,
    file: &Change,
    reviewed: &super::Reviewed,
) -> Result<String> {
    let mut patch = generate(root, file, reviewed.scope, reviewed.ignore_whitespace)?;
    if patch.digest != reviewed.digest || patch.truncated {
        return Err(GitError::Changed);
    }
    // A filtered patch deliberately omits some edits. Reconstruct the real result with all of them.
    if reviewed.ignore_whitespace {
        patch = generate(root, file, reviewed.scope, false)?;
        if patch.truncated {
            return Err(UNSUPPORTED);
        }
    }
    Ok(patch.text)
}

/// Fill context from the exact preimage in a host-generated full-index patch. This works for
/// mixed staged changes and for a saved shelf whose new blob need not exist in the repository.
pub(in crate::codex_gui::git::tool) fn context_text(
    root: &Path,
    patch: &str,
    before: bool,
) -> Result<String> {
    let header = parse_header(patch).ok_or(UNSUPPORTED)?;
    let base = base_text(root, &header)?;
    if before {
        return Ok(base);
    }
    let offsets = changed_offsets(patch);
    super::lines::apply(&base, patch, &offsets, false).map(|(text, _)| text)
}

fn changed_offsets(patch: &str) -> Vec<usize> {
    patch
        .split('\n')
        .enumerate()
        .skip_while(|(_, line)| !line.starts_with("@@ -"))
        .filter_map(|(index, line)| line.starts_with(['+', '-']).then_some(index))
        .collect()
}

/// A partial discard must never replace the file with a filtered or normalized Git representation.
pub(super) fn discard(root: &Path, file: &Change, part: &Part, working: &str) -> Result<String> {
    let (base, patch, _) = verified(root, file, Scope::Unstaged, part)?;
    let offsets = changed_offsets(&patch);
    let (expected, _) = super::lines::apply(&base, &patch, &offsets, false)?;
    let (result, _) = super::lines::apply(&base, &patch, &part.lines, true)?;
    if expected == working {
        return Ok(result);
    }
    if !expected.contains("\r\n") && expected.replace('\n', "\r\n") == working {
        return Ok(result.replace("\r\n", "\n").replace('\n', "\r\n"));
    }
    Err(GitError::Staging("client.gitStaging.cannotSplit"))
}

/// Forward applies selected lines to the older blob. Reverse keeps only *unselected* changes.
pub(super) fn materialize(
    root: &Path,
    file: &Change,
    scope: Scope,
    edit: (&Part, bool),
) -> Result<Materialized> {
    let (part, reverse) = edit;
    let (original, patch, header) = verified(root, file, scope, part)?;
    let (text, all) = super::lines::apply(&original, &patch, &part.lines, reverse)?;
    Ok(Materialized {
        text,
        mode: header.mode,
        remove: all
            && (if reverse {
                header.addition
            } else {
                header.deletion
            }),
    })
}
