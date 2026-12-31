//! Select an engine only after WebView2 has chosen the final URL and filename.
use super::{
    files, handoff, links, observe, owner, pdf, publish, responses, Engine, Snapshot, Transfer,
    TRANSFERS,
};
use tauri::AppHandle;
use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*};
use windows::core::{Result, HSTRING, PWSTR};

pub(super) fn start(
    app: &AppHandle,
    sender: Option<&ICoreWebView2>,
    args: &ICoreWebView2DownloadStartingEventArgs,
    (owner, recent): (&owner::Owner, &responses::Recent),
) -> Result<()> {
    let Some(token) = owner.track() else {
        // SAFETY: The DownloadStarting callback owns args until it returns.
        return unsafe { args.SetCancel(true) };
    };
    let mut item = prepare(app, sender, args, owner.incognito)?;
    let id = item.snapshot.id.clone();
    select_engine(app, args, recent, &mut item)?;
    if item.preview.is_none() {
        item.link_write = links::archive(app, &item.snapshot);
        item.lease = Some(token);
    }
    TRANSFERS.with_borrow_mut(|items| items.insert(id.clone(), item));
    publish(app, &id).inspect_err(|_| {
        TRANSFERS.with_borrow_mut(|items| items.remove(&id));
    })
}

fn prepare(
    app: &AppHandle,
    sender: Option<&ICoreWebView2>,
    args: &ICoreWebView2DownloadStartingEventArgs,
    incognito: bool,
) -> Result<Transfer> {
    // SAFETY: Invoked on the WebView2 apartment. Each returned string is consumed exactly once.
    let (operation, uri, suggested) = unsafe {
        let operation = args.DownloadOperation()?;
        let mut uri = PWSTR::null();
        operation.Uri(&mut uri)?;
        let uri = take_pwstr(uri);
        let mut suggested = PWSTR::null();
        args.ResultFilePath(&mut suggested)?;
        (operation, uri, take_pwstr(suggested))
    };
    let id = uuid::Uuid::new_v4().to_string();
    let preview = pdf::prepare(&operation, sender, &uri, &suggested)?;
    let path = match &preview {
        Some(preview) => preview.file.path.clone(),
        None => files::target(app, &id, &suggested)
            .map_err(|_| windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL))?,
    };
    let mut snapshot = Snapshot::new(id, &path, &uri, super::super::insecure(&uri));
    if incognito {
        snapshot.download_url = None;
        snapshot.can_copy_link = false;
    }
    Ok(Transfer {
        engine: Engine::Browser(operation),
        pending: None,
        snapshot,
        paused_by_user: false,
        path,
        lease: None,
        preview,
        link_write: None,
    })
}

fn select_engine(
    app: &AppHandle,
    args: &ICoreWebView2DownloadStartingEventArgs,
    recent: &responses::Recent,
    item: &mut Transfer,
) -> Result<()> {
    let Engine::Browser(operation) = &item.engine else {
        return Ok(());
    };
    // SAFETY: The operation belongs to this live DownloadStarting event.
    unsafe {
        let mut total = 0;
        operation.TotalBytesToReceive(&mut total)?;
        let source = item
            .snapshot
            .download_url
            .as_deref()
            .and_then(|url| recent.take(url, total))
            .filter(|_| {
                item.preview.is_none() && crate::download_files::valid_name(&item.snapshot.name)
            });
        if let Some(source) = source {
            item.snapshot.size = source.size();
            if let Some(pending) = handoff::Pending::reserve(source, operation, args)? {
                item.engine = Engine::Preparing(Box::new(pending));
                return Ok(());
            }
        }
        args.SetResultFilePath(&HSTRING::from(item.path.as_os_str()))?;
        // Keep safety decisions visible when the browser must own the response.
        args.SetHandled(item.preview.is_some())?;
        observe(operation, app, &item.snapshot.id)?;
        if item.snapshot.awaiting_confirmation {
            item.pending = Some((args.clone(), args.GetDeferral()?));
        }
    }
    Ok(())
}
