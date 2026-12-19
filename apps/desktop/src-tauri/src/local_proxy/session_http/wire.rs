//! Observe tiny_http's actual status line and fields, including its Date, Server and framing headers.
use super::{ProxySessionRequestGuard, Tracker};
use std::io::{self, Read, Write};
use tiny_http::{Method, Request, Response};

pub(in crate::local_proxy) fn record_wire_headers(guard: &ProxySessionRequestGuard, block: &[u8]) {
    let headers = String::from_utf8_lossy(block)
        .split("\r\n")
        .skip(1)
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(": "))
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect();
    Tracker::new(guard).client_response(headers);
}

struct HeaderWriter<'a, W> {
    inner: W,
    guard: Option<&'a ProxySessionRequestGuard>,
    block: Vec<u8>,
}

impl<W: Write> Write for HeaderWriter<'_, W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let written = self.inner.write(bytes)?;
        if let Some(guard) = self.guard {
            for &byte in &bytes[..written] {
                self.block.push(byte);
                if self.block.ends_with(b"\r\n\r\n") {
                    record_wire_headers(guard, &self.block);
                    self.guard = None;
                    self.block = Vec::new();
                    break;
                }
            }
        }
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

pub(in crate::local_proxy) fn respond<R: Read>(
    request: Request,
    response: Response<R>,
    guard: Option<&ProxySessionRequestGuard>,
) -> io::Result<()> {
    if guard.is_none() {
        return request.respond(response);
    }
    // Follow Request::respond's framing, flushing and disconnect handling. A second dry run would
    // invent a Content-Length for unknown-length HTTP/1.0 responses and could generate a new Date.
    let version = request.http_version().clone();
    let headers = request.headers().to_vec();
    let head = *request.method() == Method::Head;
    let mut writer = HeaderWriter {
        inner: request.into_writer(),
        guard,
        block: Vec::new(),
    };
    match response
        .raw_print(&mut writer, version, &headers, head, None)
        .and_then(|()| writer.flush())
    {
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::BrokenPipe
                    | io::ErrorKind::ConnectionAborted
                    | io::ErrorKind::ConnectionRefused
                    | io::ErrorKind::ConnectionReset
            ) =>
        {
            Ok(())
        }
        result => result,
    }
}
