use serde_json::Value;
use std::io::{self, BufRead, BufReader, Cursor, Read};

// Normal events (including large image/tool payloads) pass through byte-for-byte.
const MAX_ERROR_FRAME: usize = 64 * 1024;
pub(super) struct Reader<R> {
    input: BufReader<R>,
    scope: (String, u64),
    output: Cursor<Vec<u8>>,
    passthrough: bool,
    continued_line: bool,
}

impl<R: Read> Reader<R> {
    pub(super) fn new(input: R, scope: (String, u64)) -> Self {
        Self {
            input: BufReader::new(input),
            scope,
            output: Cursor::default(),
            passthrough: false,
            continued_line: false,
        }
    }

    fn next(&mut self) -> io::Result<Vec<u8>> {
        let mut frame = Vec::new();
        loop {
            let start = frame.len();
            let room = (MAX_ERROR_FRAME - start) as u64;
            if self
                .input
                .by_ref()
                .take(room)
                .read_until(b'\n', &mut frame)?
                == 0
            {
                return Ok(frame);
            }
            let line = &frame[start..];
            let end = !self.continued_line && matches!(line, b"\n" | b"\r\n");
            self.continued_line = !line.ends_with(b"\n");
            if end {
                if !self.passthrough {
                    rewrite(&mut frame, &self.scope);
                }
                self.passthrough = false;
                return Ok(frame);
            }
            if frame.len() == MAX_ERROR_FRAME {
                self.passthrough = true;
            }
            if self.passthrough || (start == 0 && !line.starts_with(b"data:")) {
                return Ok(frame);
            }
        }
    }
}

impl<R: Read> Read for Reader<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() {
            return Ok(0);
        }
        if self.output.position() == self.output.get_ref().len() as u64 {
            self.output = Cursor::new(self.next()?);
        }
        self.output.read(out)
    }
}

fn rewrite(frame: &mut Vec<u8>, scope: &(String, u64)) {
    let Ok(text) = std::str::from_utf8(frame) else {
        return;
    };
    if !text.contains("server_is_overloaded") {
        return;
    }
    let data = text
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .collect::<Vec<_>>()
        .join("\n");
    let Ok(mut value) = serde_json::from_str::<Value>(&data) else {
        return;
    };
    let error = match value["type"].as_str() {
        Some("error") => value.get_mut("error"),
        Some("response.failed") => value.pointer_mut("/response/error"),
        _ => None,
    };
    let Some(delay) = error.and_then(super::limit_retry) else {
        return;
    };
    super::capture(&scope.0, scope.1, delay);
    let mut output = Vec::new();
    for line in text
        .lines()
        .filter(|line| !line.is_empty() && !line.starts_with("data:"))
    {
        output.extend_from_slice(line.as_bytes());
        output.push(b'\n');
    }
    output.extend_from_slice(format!("data: {value}\n\n").as_bytes());
    *frame = output;
}
