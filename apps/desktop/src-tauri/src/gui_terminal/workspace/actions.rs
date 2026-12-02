use super::super::{
    links::{LinkRequest, LinkState},
    types::TerminalRequest,
    TerminalState,
};
use super::*;
use csw_ssh_client::{Client, Command};
use std::time::{Duration, Instant};

pub(super) struct Lease {
    token: String,
    cursor: u64,
    expires: Instant,
}
const LEASE: Duration = Duration::from_secs(30);

pub(super) async fn read<R: tauri::Runtime>(
    app: &AppHandle<R>,
    session: &Session,
    cursor: Option<u64>,
    token: Option<String>,
) -> Result<Value> {
    if let (Some(cursor), Some(token)) = (cursor, token) {
        let mut lease = session.flow.lock().await;
        if let Some(lease) = lease
            .as_mut()
            .filter(|lease| lease.token == token && !session.output.exited())
        {
            let (next, mut remaining) = session.output.credit(lease.cursor, cursor)?;
            let client = app.state::<Arc<Client>>();
            loop {
                let bytes = remaining.min(csw_ssh_client::MAX_INPUT_BYTES);
                client
                    .command(Command::OutputAck {
                        id: session.id.clone(),
                        bytes,
                    })
                    .await?;
                remaining -= bytes;
                if remaining == 0 {
                    break;
                }
            }
            lease.cursor = next;
            lease.expires = Instant::now() + LEASE;
        }
    }
    session.output.read(cursor)
}

async fn mode<R: tauri::Runtime>(
    app: &AppHandle<R>,
    session: &Session,
    token: String,
    enabled: bool,
) -> Result<()> {
    if token.is_empty() || token.len() > 100 {
        return Err(csw_ssh_client::Error::Invalid.into());
    }
    let mut lease = session.flow.lock().await;
    let same = lease.as_ref().is_some_and(|lease| lease.token == token);
    if enabled == same {
        return Ok(());
    }
    if enabled
        && lease
            .as_ref()
            .is_some_and(|lease| lease.expires > Instant::now())
    {
        return Err(csw_ssh_client::Error::Conflict.into());
    }
    let cursor = session.output.start_lease()?;
    app.state::<Arc<Client>>()
        .command(Command::OutputFlow {
            id: session.id.clone(),
            enabled,
        })
        .await?;
    *lease = enabled.then(|| Lease {
        token,
        cursor,
        expires: Instant::now() + LEASE,
    });
    Ok(())
}

pub(super) async fn shell<R: tauri::Runtime>(
    app: &AppHandle<R>,
    request: TerminalRequest,
) -> Result<()> {
    let service = app.state::<Arc<TerminalState>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.perform(request))
        .await
        .map_err(|_| Error::Closed)??;
    Ok(())
}

pub(super) async fn close<R: tauri::Runtime>(app: &AppHandle<R>, session: &Session) -> Result<()> {
    let id = session.id.clone();
    if session.ssh {
        app.state::<Arc<Client>>()
            .command(Command::Close { id })
            .await?;
    } else {
        shell(app, TerminalRequest::Close { id }).await?;
    }
    app.state::<Arc<LinkState>>()
        .perform(LinkRequest::Stop {
            scope: session.id.clone(),
        })
        .await?;
    Ok(())
}

pub(super) async fn perform<R: tauri::Runtime>(
    app: &AppHandle<R>,
    owner: &Option<String>,
    action: Request,
) -> Result<Value> {
    let id = match &action {
        Request::Write { id, .. }
        | Request::Resize { id, .. }
        | Request::Files { id, .. }
        | Request::Monitor { id }
        | Request::BinaryMode { id, .. }
        | Request::WriteBinary { id, .. }
        | Request::Link { id, .. } => id,
        _ => return Err(Error::Closed),
    };
    let session = app
        .state::<Registry>()
        .find(owner, id)?
        .ok_or(Error::Closed)?;
    if session.output.exited() {
        return if matches!(action, Request::Resize { .. }) {
            Ok(Value::Null)
        } else {
            Err(Error::Closed)
        };
    }
    if let Request::Link { id, request } = action {
        if session.ssh {
            return Err(Error::Closed);
        }
        return serialize(
            app.state::<Arc<LinkState>>()
                .perform(request.scoped(id))
                .await?,
        );
    }
    if let Request::Resize { size, .. } = action {
        size.validate()?;
        viewports::observe(app, &session, viewports::Viewport::legacy(size)).await?;
        return Ok(Value::Null);
    }
    if session.ssh {
        return ssh_action(app, &session, action).await;
    }
    let request = match action {
        Request::Write { id, data } => TerminalRequest::Write { id, data },
        _ => return Err(Error::Closed),
    };
    shell(app, request).await?;
    Ok(Value::Null)
}

async fn ssh_action<R: tauri::Runtime>(
    app: &AppHandle<R>,
    session: &Session,
    action: Request,
) -> Result<Value> {
    let client = app.state::<Arc<Client>>();
    let command = match action {
        Request::Files { id, request } => return serialize(client.files(&id, request).await?),
        Request::Monitor { id } => return serialize(client.monitor(&id).await?),
        Request::BinaryMode { token, enabled, .. } => {
            mode(app, session, token, enabled).await?;
            return Ok(Value::Null);
        }
        Request::Write { id, data } => Command::Write { id, data },
        Request::WriteBinary { id, data } => Command::WriteBinary { id, data },
        _ => return Err(Error::Closed),
    };
    client.command(command).await?;
    Ok(Value::Null)
}
