//! Narrow, authenticated browser file transfers. No route accepts a host filesystem path.
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::Value;
use tauri::AppHandle;
use tiny_http::{Method, Request, StatusCode};

use super::{request_header, respond_json, WebRequestSecurity};

mod conversation;
mod managed;
mod operations;
mod specialized;
#[cfg(test)]
mod tests;
mod tickets;

pub(super) const PATH_PREFIX: &str = "/__codex_switch__/files/";
const JSON_LIMIT: u64 = 20 * 1024 * 1024;
const ARCHIVE_LIMIT: u64 = 64 * 1024 * 1024;
const EXPORT_LIMIT: u64 = 512 * 1024 * 1024;
const MAX_OPERATIONS: usize = 2;
static OPERATIONS: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug, thiserror::Error)]
enum TransferError {
    #[error("file_transfer_invalid")]
    Invalid,
    #[error("file_transfer_too_large")]
    TooLarge,
    #[error("file_transfer_busy")]
    Busy,
    #[error("file_transfer_failed")]
    Failed,
    #[error("DREAM_SKIN_RESTART_REQUIRED")]
    RestartRequired,
}

impl TransferError {
    fn status(&self) -> StatusCode {
        StatusCode(match self {
            Self::Invalid => 400,
            Self::TooLarge => 413,
            Self::Busy => 429,
            Self::Failed => 422,
            Self::RestartRequired => 409,
        })
    }
}

struct OperationPermit;
impl OperationPermit {
    fn acquire() -> Result<Self, TransferError> {
        OPERATIONS
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < MAX_OPERATIONS).then_some(count + 1)
            })
            .map(|_| Self)
            .map_err(|_| TransferError::Busy)
    }
}
impl Drop for OperationPermit {
    fn drop(&mut self) {
        OPERATIONS.fetch_sub(1, Ordering::AcqRel);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ImportKind {
    Auth,
    AccountJson,
    CompatibleJson,
    Sub2apiJson,
    AccountArchive,
}
impl ImportKind {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "auth" => Some(Self::Auth),
            "account-json" => Some(Self::AccountJson),
            "compatible-json" => Some(Self::CompatibleJson),
            "sub2api-json" => Some(Self::Sub2apiJson),
            "account-archive" => Some(Self::AccountArchive),
            _ => None,
        }
    }
    fn limit(self) -> u64 {
        if self == Self::AccountArchive {
            ARCHIVE_LIMIT
        } else {
            JSON_LIMIT
        }
    }
}

pub(super) fn handle(app: AppHandle, mut request: Request, security: &WebRequestSecurity) {
    let route = request
        .url()
        .strip_prefix(PATH_PREFIX)
        .unwrap_or("")
        .to_string();
    if route.starts_with("download/") {
        // A prepared download has a narrower capability than the LAN management key.
        // The ticket validates origin, peer, host, current key configuration and a private cookie.
        tickets::download(request, security);
        return;
    }
    if let Err(status) = security.authorize(&request) {
        respond_json(
            request,
            status,
            &serde_json::json!({ "error": "unauthorized" }),
        );
        return;
    }
    if request.method() != &Method::Post {
        respond_json(request, StatusCode(405), &Value::Null);
        return;
    }
    let result = process(app, &mut request, &route, security);
    match result {
        Ok(operations::TransferResult::Imported(value)) => {
            respond_json(request, StatusCode(200), &value)
        }
        Ok(operations::TransferResult::Download(ticket)) => {
            tickets::respond_prepared(request, ticket)
        }
        Err(error) => respond_json(
            request,
            error.status(),
            &serde_json::json!({ "error": error.to_string() }),
        ),
    }
}

fn process(
    app: AppHandle,
    request: &mut Request,
    route: &str,
    security: &WebRequestSecurity,
) -> Result<operations::TransferResult, TransferError> {
    let _permit = OperationPermit::acquire()?;
    if matches!(route, "managed-write" | "managed-save") {
        return managed::process(app, request, route, security);
    }
    if let Some(route) = route.strip_prefix("specialized/") {
        return specialized::process(app, request, route, security);
    }
    if let Some(kind) = route.strip_prefix("import/").and_then(ImportKind::parse) {
        if request_header(request, "Content-Type") != Some("application/octet-stream") {
            return Err(TransferError::Invalid);
        }
        return operations::import(app, request, kind).map(operations::TransferResult::Imported);
    }
    let kind = route
        .strip_prefix("export/")
        .ok_or(TransferError::Invalid)?;
    if !matches!(kind, "account-archive" | "diagnostics") || request.body_length().unwrap_or(0) != 0
    {
        return Err(TransferError::Invalid);
    }
    tickets::ensure_capacity()?;
    let file = operations::export(app, kind)?;
    tickets::prepare(file, request, security).map(operations::TransferResult::Download)
}
