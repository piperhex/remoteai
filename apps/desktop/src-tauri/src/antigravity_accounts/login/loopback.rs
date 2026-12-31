//! A one-shot local landing page. Only an explicit submission may exchange an authorization code.
mod copy;
mod page;
#[cfg(test)]
mod tests;

use super::{callback, Error, Session, TTL};
use crate::storage::interface_language;
use page::Page;
use std::{
    io::{self, Write},
    sync::{Mutex, Weak},
    time::Duration,
};
use tiny_http::{HTTPVersion, Header, Method, Request, Response, Server};

pub(super) fn bind() -> Option<(Server, String)> {
    let server = Server::http(("127.0.0.1", 0)).ok()?;
    let address = server.server_addr().to_ip()?;
    Some((server, format!("http://{address}/callback")))
}

pub(super) fn serve(server: Server, session: Weak<Mutex<Session>>) -> io::Result<()> {
    std::thread::Builder::new()
        .name("antigravity-callback".into())
        .spawn(move || listen(server, session))
        .map(|_| ())
}

fn listen(server: Server, session: Weak<Mutex<Session>>) {
    while let Ok(request) = server.recv_timeout(Duration::from_millis(250)) {
        let Some(session) = session.upgrade() else {
            break;
        };
        let Ok(mut login) = session.lock() else { break };
        if login.cancelled || login.verifier.is_none() || login.started.elapsed() >= TTL {
            break;
        }
        let Some(request) = request else { continue };
        let page = classify(&request, &login);
        if page == Some(Page::Incomplete) {
            login.cancel();
        }
        drop(login);
        // The browser may have closed the tab. Never log the request URL or retry the response.
        let _ = respond(request, page);
        if page.is_some() {
            break;
        }
    }
}

fn classify(request: &Request, login: &Session) -> Option<Page> {
    let query = request.url().strip_prefix("/callback?")?;
    let mut hosts = request.headers().iter().filter(|h| h.field.equiv("Host"));
    let host = hosts.next()?.value.as_str();
    if request.method() != &Method::Get
        || hosts.next().is_some()
        || format!("http://{host}/callback") != login.redirect
    {
        return None;
    }
    let url = format!("{}?{query}", login.redirect);
    match callback(&url, &login.state, &login.redirect) {
        Ok(_) => Some(Page::Ready),
        Err(Error::SignedOut) => Some(Page::Incomplete),
        Err(_) => None,
    }
}

fn respond(request: Request, page: Option<Page>) -> io::Result<()> {
    let mut response = match page {
        Some(page) => Response::from_string(page.render(interface_language())),
        None => Response::from_string("").with_status_code(404),
    };
    for (name, value) in [
        ("Content-Type", "text/html; charset=utf-8"),
        ("Cache-Control", "no-store"),
        ("Referrer-Policy", "no-referrer"),
        (
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        ),
    ] {
        let header = Header::from_bytes(name, value)
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        response.add_header(header);
    }
    // tiny_http strips Connection headers. Use HTTP/1.0 without keep-alive on every reply,
    // including rejected requests, so the browser cannot reuse a socket after the listener exits.
    let head = request.method() == &Method::Head;
    let mut writer = request.into_writer();
    response.raw_print(&mut writer, HTTPVersion(1, 0), &[], head, None)?;
    writer.flush()
}
