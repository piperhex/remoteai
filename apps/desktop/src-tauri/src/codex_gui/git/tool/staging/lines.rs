//! Select lines from one host-generated unified diff, retaining exact blob bytes outside the hunks.
use super::{GitError, Result};
use std::collections::BTreeSet;

struct Projection<'a> {
    original: std::str::SplitInclusive<'a, char>,
    cursor: usize,
    output: String,
}

impl<'a> Projection<'a> {
    fn consume(&mut self) -> Result<&'a str> {
        let old = self.original.next().ok_or(GitError::Changed)?;
        self.cursor += 1;
        Ok(old)
    }

    fn start_hunk(&mut self, header: &str) -> Result<()> {
        let range = header
            .strip_prefix("@@ -")
            .and_then(|line| line.split_once(' '))
            .map(|(range, _)| range)
            .ok_or(GitError::File)?;
        let (start, count) = range.split_once(',').unwrap_or((range, "1"));
        let line: usize = start.parse().map_err(|_| GitError::File)?;
        let before = if count == "0" {
            line
        } else {
            line.saturating_sub(1)
        };
        if before < self.cursor {
            return Err(GitError::Changed);
        }
        while self.cursor < before {
            let next = self.consume()?;
            self.output.push_str(next);
        }
        Ok(())
    }

    fn row(&mut self, sign: u8, text: &str, take: bool) -> Result<()> {
        if sign != b'+' && self.consume()? != text {
            return Err(GitError::Changed);
        }
        if sign == b' ' || (sign == b'+') == take {
            // A final unterminated line cannot be joined to a new line by a partial replacement.
            if !self.output.is_empty() && !self.output.ends_with('\n') {
                return Err(GitError::Staging("client.gitStaging.lineEnding"));
            }
            self.output.push_str(text);
        }
        Ok(())
    }
}

/// Offsets refer to the full patch, including its headings. Reject stale, header and context offsets.
pub(super) fn apply(
    base: &str,
    patch: &str,
    offsets: &[usize],
    reverse: bool,
) -> Result<(String, bool)> {
    let mut remaining: BTreeSet<_> = offsets.iter().copied().collect();
    if offsets.is_empty() || remaining.len() != offsets.len() {
        return Err(GitError::Selection);
    }
    let mut output = Projection {
        original: base.split_inclusive('\n'),
        cursor: 0,
        output: String::with_capacity(base.len()),
    };
    let mut in_hunk = false;
    let mut changes = 0;
    let mut lines = patch.split_inclusive('\n').enumerate().peekable();
    while let Some((offset, row)) = lines.next() {
        if row.starts_with("@@ -") {
            output.start_hunk(row)?;
            in_hunk = true;
            continue;
        }
        if !in_hunk || row.starts_with('\\') {
            continue;
        }
        let sign = row.as_bytes()[0];
        if !matches!(sign, b'+' | b'-' | b' ') {
            return Err(GitError::File);
        }
        let raw = &row[1..];
        let text = if lines.peek().is_some_and(|(_, next)| next.starts_with('\\')) {
            raw.strip_suffix('\n').unwrap_or(raw)
        } else {
            raw
        };
        let selected = sign != b' ' && remaining.remove(&offset);
        changes += usize::from(sign != b' ');
        output.row(sign, text, selected != reverse)?;
    }
    if !remaining.is_empty() {
        return Err(GitError::Selection);
    }
    for line in output.original {
        output.output.push_str(line);
    }
    Ok((output.output, changes == offsets.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_additions_and_deletions_across_hunks_without_losing_context() {
        let base = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n";
        let patch = "header\n@@ -1,2 +1,3 @@\n a\n+b1\n b\n@@ -8,2 +9,2 @@\n h\n-i\n+i2\n";
        assert_eq!(
            apply(base, patch, &[3], false).unwrap().0,
            "a\nb1\nb\nc\nd\ne\nf\ng\nh\ni\nj\n"
        );
        assert_eq!(
            apply(base, patch, &[7, 8], false).unwrap().0,
            "a\nb\nc\nd\ne\nf\ng\nh\ni2\nj\n"
        );
        assert_eq!(
            apply(base, patch, &[3], true).unwrap().0,
            "a\nb\nc\nd\ne\nf\ng\nh\ni2\nj\n"
        );
        for invalid in [vec![], vec![3, 3], vec![4], vec![1], vec![9]] {
            assert!(apply(base, patch, &invalid, false).is_err());
        }
    }

    #[test]
    fn preserves_crlf_and_missing_final_newline() {
        let patch = "@@ -1,2 +1,2 @@\n a\r\n-before\n\\ old\n+after\n\\ new\n";
        assert_eq!(
            apply("a\r\nbefore", patch, &[2, 4], false).unwrap(),
            ("a\r\nafter".into(), true)
        );
        assert!(apply("a\r\nbefore", patch, &[4], false).is_err());
        assert!(apply("a\r\nchanged", patch, &[2], false).is_err());
    }

    #[test]
    fn projects_additions_to_empty_file_and_partial_deletions() {
        assert_eq!(
            apply("", "@@ -0,0 +1,3 @@\n+a\n+b\n+c\n", &[2], false)
                .unwrap()
                .0,
            "b\n"
        );
        assert_eq!(
            apply("1\n2\n", "@@ -1,2 +0,0 @@\n-1\n-2\n", &[1], false)
                .unwrap()
                .0,
            "2\n"
        );
    }
}
