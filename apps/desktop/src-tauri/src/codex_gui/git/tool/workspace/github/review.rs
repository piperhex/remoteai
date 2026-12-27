use super::{
    file_patch, target::verify, validate_path, Decision, Line, Response, Result, Target, BAD_INPUT,
    STALE,
};
use serde_json::{json, Value};
use std::path::Path;

fn start(part: &str, prefix: char) -> Option<u32> {
    part.strip_prefix(prefix)?.split(',').next()?.parse().ok()
}

/// Match only added or removed lines in the actual, reverified GitHub patch. Context and
/// hunk headers are deliberately not comment targets in this client.
fn commentable(patch: &str, target: &Line) -> bool {
    let (mut old, mut new) = (0u32, 0u32);
    let mut in_hunk = false;
    for row in patch.lines() {
        if row.starts_with("@@ ") {
            let mut parts = row.split_ascii_whitespace().skip(1);
            let Some(a) = parts.next().and_then(|s| start(s, '-')) else {
                return false;
            };
            let Some(b) = parts.next().and_then(|s| start(s, '+')) else {
                return false;
            };
            if parts.next() != Some("@@") {
                return false;
            }
            (old, new) = (a, b);
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        match row.as_bytes().first() {
            Some(b'+') => {
                if target.side == "RIGHT" && target.line == new {
                    return true;
                }
                new = new.saturating_add(1);
            }
            Some(b'-') => {
                if target.side == "LEFT" && target.line == old {
                    return true;
                }
                old = old.saturating_add(1);
            }
            Some(b' ') => {
                new = new.saturating_add(1);
                old = old.saturating_add(1);
            }
            _ => {}
        }
    }
    false
}

fn review_data(
    pr: &Target,
    decision: &Decision,
    body: &str,
    line: Option<&Line>,
) -> Result<(&'static str, Value)> {
    if (body.trim().is_empty() && !matches!(decision, Decision::Approve))
        || body.len() > 64_000
        || body.contains('\0')
    {
        return Err(BAD_INPUT);
    }
    if let Some(line) = line {
        validate_path(&line.path)?;
        if !matches!(decision, Decision::Comment)
            || line.path.len() > 4096
            || line.path.chars().any(char::is_control)
            || line.line == 0
            || line.line > i32::MAX as u32
            || !matches!(line.side.as_str(), "LEFT" | "RIGHT")
        {
            return Err(BAD_INPUT);
        }
        return Ok((
            "comments",
            json!({
                "commit_id": pr.oid, "path": line.path, "line": line.line, "side": line.side, "body": body,
            }),
        ));
    }
    let event = match decision {
        Decision::Comment => "COMMENT",
        Decision::Approve => "APPROVE",
        Decision::RequestChanges => "REQUEST_CHANGES",
    };
    Ok((
        "reviews",
        json!({"event":event,"commit_id":pr.oid,"body":body}),
    ))
}

pub(super) fn submit(
    root: &Path,
    pr: Target,
    decision: Decision,
    body: String,
    line: Option<Line>,
) -> Result<Response> {
    let (resource, payload) = review_data(&pr, &decision, &body, line.as_ref())?;
    if let Some(line) = &line {
        let patch = file_patch(root, &pr, &line.path)?;
        if !commentable(&patch, line) {
            return Err(STALE);
        }
    }
    let repo = verify(root, &pr, true)?;
    repo.send(
        root,
        "POST",
        &format!("pulls/{}/{resource}", pr.number),
        payload,
    )?;
    Ok(Response::Done)
}

#[cfg(test)]
mod tests {
    use super::*;
    const PATCH: &str =
        "@@ -1,2 +1,3 @@\n keep\n-before\n+after\n+more\n@@ -23 +24,0 @@\n-removed\n";

    fn target() -> Target {
        Target {
            number: 1,
            oid: "a".repeat(40),
            url: "https://github.com/user/project/pull/1".into(),
            base: "main".into(),
            base_oid: "b".repeat(40),
        }
    }

    fn line(number: u32, side: &str) -> Line {
        Line {
            path: "src/example.ts".into(),
            line: number,
            side: side.into(),
        }
    }

    #[test]
    fn github_review_preserves_the_exact_commit_and_historical_side() {
        let pr = target();
        let (path, data) =
            review_data(&pr, &Decision::Comment, "fix", Some(&line(2, "LEFT"))).unwrap();
        assert_eq!(path, "comments");
        assert_eq!(
            data,
            json!({"commit_id":pr.oid,"side":"LEFT","line":2,"path":"src/example.ts","body":"fix"})
        );
        let (path, data) = review_data(&pr, &Decision::Approve, "", None).unwrap();
        assert_eq!(path, "reviews");
        assert_eq!(data["event"], "APPROVE");
        assert!(review_data(&pr, &Decision::RequestChanges, "", None).is_err());
        for bad in [
            line(0, "LEFT"),
            line(2, "left"),
            line(u32::MAX, "RIGHT"),
            Line {
                path: "../outside".into(),
                ..line(1, "LEFT")
            },
            Line {
                path: "bad\npath".into(),
                ..line(1, "LEFT")
            },
        ] {
            assert!(review_data(&pr, &Decision::Comment, "body", Some(&bad)).is_err());
        }
        assert!(review_data(&pr, &Decision::Approve, "body", Some(&line(2, "LEFT"))).is_err());
    }

    #[test]
    fn inline_review_requires_a_real_changed_line_on_its_own_side() {
        assert!(commentable(PATCH, &line(2, "LEFT")));
        assert!(commentable(PATCH, &line(2, "RIGHT")));
        assert!(commentable(PATCH, &line(3, "RIGHT")));
        assert!(commentable(PATCH, &line(23, "LEFT")));
        for bad in [
            line(1, "LEFT"),
            line(1, "RIGHT"),
            line(3, "LEFT"),
            line(23, "RIGHT"),
            line(24, "LEFT"),
        ] {
            assert!(!commentable(PATCH, &bad));
        }
    }
}
