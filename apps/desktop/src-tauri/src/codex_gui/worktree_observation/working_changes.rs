//! Pin the Git tree once. Only dirty and untracked files need a working-copy before image.
use super::{Observation, MAX_BYTES, MAX_FILES, MAX_RESULTS, SCAN_TIME};
use crate::codex_gui::git;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
};

const LIST_BYTES: usize = 8 * 1024 * 1024;
const FILE_PREVIEW: usize = 128 * 1024;
const BASELINE_TEXT: usize = 8 * 1024 * 1024;
const TURN_PREVIEW: usize = 64 * 1024;

pub(super) struct WorkingChanges {
    tree: String,
    dirty: BTreeMap<String, Option<Image>>,
}

#[derive(Serialize)]
pub(super) struct Preview {
    pub(super) path: String,
    kind: &'static str,
    diff: String,
}

struct Image {
    digest: Option<[u8; 32]>,
    text: Option<String>,
}

impl Image {
    fn absent() -> Self {
        Self {
            digest: None,
            text: Some(String::new()),
        }
    }
}

fn output(root: &Path, args: &[&str], limit: usize) -> Option<Vec<u8>> {
    let mut child = git::command(root)
        .env("GIT_NO_LAZY_FETCH", "1")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut bytes = Vec::new();
    // Dropping the pipe also stops Git from filling memory on an oversized listing or blob.
    let size = child
        .stdout
        .take()?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes);
    let status = child.wait().ok()?;
    (size.ok()? <= limit && status.success()).then_some(bytes)
}

enum TreeEntry {
    Missing,
    Blob(String),
    Symlink,
}

// Old object ids let newly dirtied files recover their before image without reading every clean file.
fn candidates(root: &Path, tree: &str) -> Option<BTreeMap<String, TreeEntry>> {
    let raw = output(
        root,
        &[
            "diff",
            "--raw",
            "--no-ext-diff",
            "--ignore-submodules=all",
            "--no-renames",
            "--no-abbrev",
            "--relative",
            "-z",
            tree,
            "--",
            ".",
        ],
        LIST_BYTES,
    )?;
    let raw = std::str::from_utf8(&raw).ok()?;
    let mut fields = raw.split_terminator('\0');
    let mut paths = BTreeMap::new();
    while let Some(header) = fields.next() {
        let path = fields.next()?;
        let mut parts = header.strip_prefix(':')?.split_whitespace();
        let (old_mode, new_mode, oid) = (parts.next()?, parts.next()?, parts.next()?);
        if old_mode == "160000" || new_mode == "160000" {
            continue;
        }
        let entry = match old_mode {
            "000000" => TreeEntry::Missing,
            "120000" => TreeEntry::Symlink,
            _ => TreeEntry::Blob(oid.to_owned()),
        };
        paths.insert(path.to_owned(), entry);
        if paths.len() > MAX_FILES {
            return None;
        }
    }
    let others = output(
        root,
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            ".",
        ],
        LIST_BYTES,
    )?;
    for path in std::str::from_utf8(&others).ok()?.split_terminator('\0') {
        if !path.ends_with('/') {
            paths.entry(path.to_owned()).or_insert(TreeEntry::Missing);
            if paths.len() > MAX_FILES {
                return None;
            }
        }
    }
    Some(paths)
}

struct Budget {
    bytes: u64,
    text: usize,
    started: Instant,
}

impl Budget {
    fn new() -> Self {
        Self {
            bytes: MAX_BYTES,
            text: BASELINE_TEXT,
            started: Instant::now(),
        }
    }
}

fn decode(bytes: &[u8]) -> Option<String> {
    let utf16 = bytes
        .strip_prefix(&[0xff, 0xfe])
        .map(|b| (b, true))
        .or_else(|| bytes.strip_prefix(&[0xfe, 0xff]).map(|b| (b, false)));
    if let Some((bytes, little)) = utf16 {
        let (pairs, trailing) = bytes.as_chunks::<2>();
        if !trailing.is_empty() {
            return None;
        }
        let words = pairs.iter().map(|&pair| {
            if little {
                u16::from_le_bytes(pair)
            } else {
                u16::from_be_bytes(pair)
            }
        });
        return char::decode_utf16(words)
            .collect::<Result<String, _>>()
            .ok();
    }
    if bytes.contains(&0) {
        return None;
    }
    std::str::from_utf8(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes))
        .ok()
        .map(str::to_owned)
}

fn working_image(root: &Path, name: &str, budget: &mut Budget) -> Option<Image> {
    if budget.started.elapsed() > SCAN_TIME {
        return None;
    }
    let path = root.join(name);
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Some(Image::absent()),
        Err(_) => return None,
    };
    if !path.parent()?.canonicalize().ok()?.starts_with(root) {
        return None;
    }
    let mut hash = Sha256::new();
    let mut text = None;
    if meta.is_symlink() {
        hash.update(b"link");
        hash.update(fs::read_link(path).ok()?.as_os_str().as_encoded_bytes());
    } else if meta.is_file() && meta.len() <= budget.bytes {
        hash.update(b"file");
        let mut reader = fs::File::open(path).ok()?.take(budget.bytes + 1);
        let size = if meta.len() <= FILE_PREVIEW.min(budget.text) as u64 {
            let mut bytes = Vec::new();
            // A concurrently growing file must not defeat the preview limit.
            let size = reader
                .by_ref()
                .take(FILE_PREVIEW as u64 + 1)
                .read_to_end(&mut bytes)
                .ok()? as u64;
            hash.update(&bytes);
            if size <= FILE_PREVIEW as u64 {
                text = decode(&bytes).filter(|value| value.len() <= budget.text);
                budget.text -= text.as_ref().map_or(0, String::len);
            }
            size + io::copy(&mut reader, &mut hash).ok()?
        } else {
            io::copy(&mut reader, &mut hash).ok()?
        };
        budget.bytes = budget.bytes.checked_sub(size)?;
    } else {
        return None;
    }
    Some(Image {
        digest: Some(hash.finalize().into()),
        text,
    })
}

fn preview(
    root: &Path,
    before: Option<&Image>,
    tree: Option<&TreeEntry>,
    after: Image,
) -> Option<(&'static str, String)> {
    let existed = before.map_or(
        matches!(tree, Some(TreeEntry::Blob(_) | TreeEntry::Symlink)),
        |old| old.digest.is_some(),
    );
    let kind = if after.digest.is_none() {
        "delete"
    } else if existed {
        "update"
    } else {
        "add"
    };
    let new = after.text?;
    let old = match (before, tree) {
        (Some(old), _) => old.text.as_deref()?.to_owned(),
        (_, Some(TreeEntry::Blob(oid))) => {
            decode(&output(root, &["cat-file", "blob", oid], FILE_PREVIEW)?)?
        }
        (_, Some(TreeEntry::Symlink)) => return None,
        _ => String::new(),
    };
    let old = old.replace("\r\n", "\n");
    let new = new.replace("\r\n", "\n");
    let diff = similar::TextDiff::configure()
        .timeout(Duration::from_millis(50))
        .diff_lines(&old, &new)
        .unified_diff()
        .to_string();
    Some((kind, diff))
}

impl WorkingChanges {
    pub(super) fn start(root: &Path) -> Option<Self> {
        let tree = output(root, &["rev-parse", "--verify", "HEAD^{tree}"], 128)
            .or_else(|| output(root, &["hash-object", "-t", "tree", "--stdin"], 128))?;
        let tree = std::str::from_utf8(&tree).ok()?.trim().to_owned();
        let mut dirty = BTreeMap::new();
        let mut budget = Budget::new();
        for path in candidates(root, &tree)?.into_keys() {
            let image = working_image(root, &path, &mut budget);
            dirty.insert(path, image);
        }
        Some(Self { tree, dirty })
    }

    pub(super) fn finish(self, root: &Path) -> Option<Observation> {
        let now = candidates(root, &self.tree)?;
        let paths = self.dirty.keys().chain(now.keys()).collect::<BTreeSet<_>>();
        let mut result = Observation {
            paths: vec![],
            previews: vec![],
            complete: true,
        };
        let mut budget = Budget::new();
        let mut remaining = TURN_PREVIEW;
        for path in paths {
            if result.paths.len() == MAX_RESULTS {
                result.complete = false;
                break;
            }
            let before = match self.dirty.get(path) {
                Some(Some(image)) => Some(image),
                Some(None) => {
                    result.complete = false;
                    continue;
                }
                None => None,
            };
            let Some(after) = working_image(root, path, &mut budget) else {
                result.complete = false;
                // Git still establishes a change for a previously clean path.
                if before.is_none() {
                    result.paths.push(path.clone());
                }
                continue;
            };
            if before.is_some_and(|old| old.digest == after.digest) {
                continue;
            }
            let tree = now.get(path);
            if before.is_none()
                && matches!(tree, None | Some(TreeEntry::Missing))
                && after.digest.is_none()
            {
                continue;
            }
            result.paths.push(path.clone());
            if remaining == 0 {
                continue;
            }
            let Some((kind, diff)) = preview(root, before, tree, after) else {
                continue;
            };
            if diff.len() <= remaining {
                remaining -= diff.len();
                result.previews.push(Preview {
                    path: path.clone(),
                    kind,
                    diff,
                });
            }
        }
        Some(result)
    }
}

#[cfg(test)]
mod decoding_tests {
    use super::decode;

    #[test]
    fn reads_both_utf16_byte_orders_and_rejects_incomplete_code_units() {
        assert_eq!(decode(&[0xff, 0xfe, 0x2d, 0x4e]).as_deref(), Some("中"));
        assert_eq!(decode(&[0xfe, 0xff, 0x4e, 0x2d]).as_deref(), Some("中"));
        assert_eq!(decode(&[0xff, 0xfe, 0x2d]), None);
        assert_eq!(decode(&[0xfe, 0xff, 0xd8, 0x00]), None);
    }
}
