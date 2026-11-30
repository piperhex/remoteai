use std::{
    collections::HashMap,
    fs::File,
    net::IpAddr,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

use rand::RngCore;
use tiny_http::{Method, Request, Response, StatusCode};

use super::super::{constant_time_equal, header, request_header, respond_json, WebRequestSecurity};
use super::{operations::ExportFile, TransferError, PATH_PREFIX};

const TICKET_LIFETIME: Duration = Duration::from_secs(120);
const MAX_TICKETS: usize = 4;
const CLEANUP_INTERVAL: Duration = Duration::from_secs(5);

struct Ticket {
    file: ExportFile,
    binding: Binding,
    cookie: String,
    secure: bool,
    expires: Instant,
}

#[derive(PartialEq, Eq)]
struct Binding {
    peer: IpAddr,
    host: String,
    key: Option<Arc<str>>,
    public_origin: Option<Arc<str>>,
}

pub(super) struct PreparedTicket {
    token: String,
    cookie: String,
    secure: bool,
    filename: String,
    pub(super) result: Option<serde_json::Value>,
}

fn registry() -> &'static Mutex<HashMap<String, Ticket>> {
    static TICKETS: OnceLock<Mutex<HashMap<String, Ticket>>> = OnceLock::new();
    TICKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn random_secret() -> String {
    let mut bytes = [0_u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn binding(request: &Request, security: &WebRequestSecurity) -> Result<Binding, TransferError> {
    Ok(Binding {
        peer: request.remote_addr().ok_or(TransferError::Invalid)?.ip(),
        host: request_header(request, "Host")
            .ok_or(TransferError::Invalid)?
            .to_ascii_lowercase(),
        key: security.lan_api_key.clone(),
        public_origin: security.public_origin.clone(),
    })
}

fn prune() -> Result<(), TransferError> {
    let mut guard = registry().lock().map_err(|_| TransferError::Failed)?;
    let expired: Vec<String> = guard
        .iter()
        .filter(|(_, ticket)| ticket.expires <= Instant::now())
        .map(|(token, _)| token.clone())
        .collect();
    let removed: Vec<Ticket> = expired
        .into_iter()
        .filter_map(|token| guard.remove(&token))
        .collect();
    drop(guard);
    drop(removed);
    Ok(())
}

pub(super) fn ensure_capacity() -> Result<(), TransferError> {
    prune()?;
    if registry().lock().map_err(|_| TransferError::Failed)?.len() >= MAX_TICKETS {
        return Err(TransferError::Busy);
    }
    Ok(())
}

pub(super) fn prepare(
    file: ExportFile,
    request: &Request,
    security: &WebRequestSecurity,
) -> Result<PreparedTicket, TransferError> {
    ensure_capacity()?;
    start_cleanup()?;
    let token = random_secret();
    let prepared = PreparedTicket {
        token: token.clone(),
        cookie: random_secret(),
        filename: file.filename.clone(),
        result: None,
        // authorize() has already validated this Origin. Never trust forwarding headers here.
        secure: request_header(request, "Origin")
            .is_some_and(|origin| origin.starts_with("https://")),
    };
    let ticket = Ticket {
        file,
        binding: binding(request, security)?,
        cookie: prepared.cookie.clone(),
        secure: prepared.secure,
        expires: Instant::now() + TICKET_LIFETIME,
    };
    let mut guard = registry().lock().map_err(|_| TransferError::Failed)?;
    if guard.len() >= MAX_TICKETS {
        return Err(TransferError::Busy);
    }
    guard.insert(token.clone(), ticket);
    drop(guard);
    Ok(prepared)
}

fn start_cleanup() -> Result<(), TransferError> {
    static CLEANUP: OnceLock<Result<(), ()>> = OnceLock::new();
    let result = CLEANUP.get_or_init(|| {
        std::thread::Builder::new()
            .name("web-download-expiry".into())
            .spawn(|| loop {
                std::thread::sleep(CLEANUP_INTERVAL);
                if prune().is_err() {
                    eprintln!("Web download expiry cleanup failed");
                }
            })
            .map(|_| ())
            .map_err(|_| ())
    });
    result
        .as_ref()
        .map(|_| ())
        .map_err(|_| TransferError::Failed)
}

fn remove(token: &str) {
    match registry().lock() {
        Ok(mut guard) => {
            let removed = guard.remove(token);
            drop(guard);
            drop(removed);
        }
        Err(_) => eprintln!("Web download cleanup lock is unavailable"),
    }
}

fn cookie_header(ticket: &PreparedTicket, lifetime: u64) -> String {
    format!(
        "rai_dl_{}={}; Path={}download/{}/file; Max-Age={lifetime}; HttpOnly; SameSite=Strict{}",
        ticket.token,
        ticket.cookie,
        PATH_PREFIX,
        ticket.token,
        if ticket.secure { "; Secure" } else { "" }
    )
}

pub(super) fn respond_prepared(request: Request, ticket: PreparedTicket) {
    let payload = serde_json::json!({
        "downloadPath": format!("{PATH_PREFIX}download/{}/file", ticket.token),
        "filename": ticket.filename,
        "result": ticket.result,
    });
    let response = Response::from_string(payload.to_string())
        .with_header(header("Content-Type", "application/json"))
        .with_header(header("Cache-Control", "no-store"))
        .with_header(header("Referrer-Policy", "no-referrer"))
        .with_header(header("X-Content-Type-Options", "nosniff"))
        .with_header(header(
            "Set-Cookie",
            &cookie_header(&ticket, TICKET_LIFETIME.as_secs()),
        ));
    if request.respond(response).is_err() {
        remove(&ticket.token);
    }
}

fn cookie_matches(request: &Request, token: &str, expected: &str) -> bool {
    let name = format!("rai_dl_{token}");
    request_header(request, "Cookie")
        .unwrap_or("")
        .split(';')
        .filter_map(|pair| pair.trim().split_once('='))
        .any(|(key, value)| key == name && constant_time_equal(expected, value))
}

fn claim(request: &Request, security: &WebRequestSecurity) -> Result<(String, Ticket), StatusCode> {
    if request.method() != &Method::Get {
        return Err(StatusCode(405));
    }
    if !security.same_origin_request(request)
        || request_header(request, "Sec-Fetch-Site")
            .is_some_and(|site| !matches!(site, "same-origin" | "none"))
    {
        return Err(StatusCode(403));
    }
    let route = request
        .url()
        .strip_prefix(PATH_PREFIX)
        .and_then(|path| path.strip_prefix("download/"))
        .and_then(|path| path.split_once('/'))
        .ok_or(StatusCode(404))?;
    let (token, filename) = route;
    if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(StatusCode(404));
    }
    let binding = binding(request, security).map_err(|_| StatusCode(403))?;
    prune().map_err(|_| StatusCode(503))?;
    let mut guard = registry().lock().map_err(|_| StatusCode(503))?;
    let ticket = guard.get(token).ok_or(StatusCode(404))?;
    if ticket.binding != binding
        || filename != "file"
        || !cookie_matches(request, token, &ticket.cookie)
    {
        return Err(StatusCode(403));
    }
    let ticket = guard.remove(token).ok_or(StatusCode(404))?;
    Ok((token.to_owned(), ticket))
}

pub(super) fn download(request: Request, security: &WebRequestSecurity) {
    let _permit = match super::OperationPermit::acquire() {
        Ok(permit) => permit,
        Err(error) => {
            respond_json(request, error.status(), &serde_json::Value::Null);
            return;
        }
    };
    let (token, ticket) = match claim(&request, security) {
        Ok(ticket) => ticket,
        Err(status) => {
            respond_json(request, status, &serde_json::Value::Null);
            return;
        }
    };
    let file = match File::open(&ticket.file.path) {
        Ok(file) => file,
        Err(_) => {
            respond_json(request, StatusCode(404), &serde_json::Value::Null);
            return;
        }
    };
    respond_download(request, token, ticket, file);
}

fn respond_download(request: Request, token: String, ticket: Ticket, file: File) {
    let cookie = PreparedTicket {
        token,
        cookie: String::new(),
        secure: ticket.secure,
        filename: ticket.file.filename.clone(),
        result: None,
    };
    let response = Response::from_file(file)
        .with_header(header("Content-Type", "application/octet-stream"))
        .with_header(header(
            "Content-Disposition",
            &format!(
                "attachment; filename*=UTF-8''{}",
                percent_encoding::utf8_percent_encode(
                    &ticket.file.filename,
                    percent_encoding::NON_ALPHANUMERIC
                )
            ),
        ))
        .with_header(header("Cache-Control", "no-store"))
        .with_header(header("Referrer-Policy", "no-referrer"))
        .with_header(header("X-Content-Type-Options", "nosniff"))
        .with_header(header("Set-Cookie", &cookie_header(&cookie, 0)));
    // A disconnect consumes the single-use capability. The user can generate a new export.
    if request.respond(response).is_err() {
        eprintln!("Web file download was interrupted");
    }
    drop(ticket.file.directory);
}

#[cfg(test)]
#[path = "ticket_tests.rs"]
mod tests;
