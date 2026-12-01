use super::{screenshot::MAX_CAPTURE_BYTES, Error, Result};
use std::time::Duration;
use tokio::sync::oneshot;

async fn receive<T>(receiver: oneshot::Receiver<T>) -> Result<T> {
    tokio::time::timeout(Duration::from_secs(5), receiver)
        .await
        .map_err(|_| Error::Unavailable)?
        .map_err(|_| Error::Unavailable)
}

#[cfg(target_os = "macos")]
pub(super) async fn capture(view: tauri::Webview) -> Result<(&'static str, Vec<u8>)> {
    use std::ffi::c_void;
    type Sender = oneshot::Sender<Vec<u8>>;
    extern "C" {
        fn capture_browser_viewport(
            view: *mut c_void,
            context: *mut c_void,
            reply: extern "C" fn(*mut c_void, *const u8, usize),
        );
    }
    extern "C" fn reply(context: *mut c_void, bytes: *const u8, len: usize) {
        // The Objective-C completion calls us once with the Box allocated below, keeping NSData alive until return.
        let sender = unsafe { Box::from_raw(context.cast::<Sender>()) };
        if !bytes.is_null() && len > 0 && len <= MAX_CAPTURE_BYTES {
            // NSData guarantees that bytes covers its reported length during this callback.
            let data = unsafe { std::slice::from_raw_parts(bytes, len) }.to_vec();
            // A closed receiver means the caller timed out.
            drop(sender.send(data));
        }
    }
    let (sender, receiver) = oneshot::channel();
    view.with_webview(move |webview| {
        let context = Box::into_raw(Box::new(sender)).cast();
        // Tauri invokes this callback on the main thread with the live WKWebView.
        unsafe { capture_browser_viewport(webview.inner(), context, reply) };
    })
    .map_err(|_| Error::Unavailable)?;
    Ok(("image/jpeg", receive(receiver).await?))
}

#[cfg(target_os = "linux")]
pub(super) async fn capture(view: tauri::Webview) -> Result<(&'static str, Vec<u8>)> {
    use webkit2gtk::{gio, SnapshotOptions, SnapshotRegion, WebViewExt};
    let (sender, receiver) = oneshot::channel();
    view.with_webview(move |webview| {
        webview.inner().snapshot(
            SnapshotRegion::Visible,
            SnapshotOptions::empty(),
            None::<&gio::Cancellable>,
            move |result| {
                let pixels = result
                    .ok()
                    .and_then(|surface| cairo::ImageSurface::try_from(surface).ok())
                    .and_then(|image| image.take_data().ok());
                // A closed receiver means the caller timed out.
                drop(sender.send(pixels));
            },
        );
    })
    .map_err(|_| Error::Unavailable)?;
    let pixels = receive(receiver).await?.ok_or(Error::Unavailable)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut png = Vec::new();
        pixels
            .into_inner()
            .write_to_png(&mut png)
            .map_err(|_| Error::Unavailable)?;
        if png.len() <= MAX_CAPTURE_BYTES {
            return Ok(("image/png", png));
        }
        let image = image::load_from_memory(&png)
            .map_err(|_| Error::Unavailable)?
            .into_rgb8();
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 70)
            .encode_image(&image)
            .map_err(|_| Error::Unavailable)?;
        Ok(("image/jpeg", jpeg))
    })
    .await
    .map_err(|_| Error::Unavailable)?
}
