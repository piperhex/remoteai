//! DownloadStarting lacks the request method. Match it once against a recent
//! response in this exact tab, without collecting cookies, auth values or URLs.
use super::backend::http::{strong_etag, Metadata, Source};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    collections::VecDeque,
    rc::Rc,
    time::{Duration, Instant},
};
use webview2_com::{
    take_pwstr, Microsoft::Web::WebView2::Win32::*, WebResourceResponseReceivedEventHandler,
};
use windows::core::{w, Interface, Result, PCWSTR, PWSTR};

const MAX_RECENT: usize = 32;
const MAX_AGE: Duration = Duration::from_secs(15);

struct Response {
    time: Instant,
    key: [u8; 32],
    metadata: Metadata,
}

#[derive(Clone, Default)]
pub(super) struct Recent(Rc<RefCell<VecDeque<Response>>>);

impl Recent {
    pub(super) fn observe(core: &ICoreWebView2, enabled: bool) -> Result<Self> {
        let recent = Self::default();
        if !enabled {
            return Ok(recent);
        }
        let observed = recent.clone();
        // SAFETY: The response callback and its bounded cache stay on this WebView's apartment.
        unsafe {
            core.cast::<ICoreWebView2_2>()?
                .add_WebResourceResponseReceived(
                    &WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
                        if let Some(args) = args {
                            if observed.record(&args).is_err() {
                                // Unknown context must never authorize a GET based on an earlier response.
                                observed.0.borrow_mut().clear();
                            }
                        }
                        Ok(())
                    })),
                    &mut 0,
                )?;
        }
        Ok(recent)
    }

    fn record(&self, args: &ICoreWebView2WebResourceResponseReceivedEventArgs) -> Result<()> {
        // SAFETY: Called synchronously on the response event's apartment. Each string is consumed once.
        unsafe {
            let request = args.Request()?;
            let mut uri = PWSTR::null();
            request.Uri(&mut uri)?;
            let uri = take_pwstr(uri);
            if !uri.starts_with("https://") && !uri.starts_with("http://") {
                return Ok(());
            }
            self.remember(&uri, candidate(&request, &args.Response()?)?);
        }
        Ok(())
    }

    fn remember(&self, uri: &str, metadata: Option<Metadata>) {
        let mut recent = self.0.borrow_mut();
        if recent.is_empty() && metadata.is_none() {
            return;
        }
        let key = fingerprint(uri);
        // A matching POST or authenticated request invalidates any previous GET.
        recent.retain(|item| item.key != key && item.time.elapsed() < MAX_AGE);
        if let Some(metadata) = metadata {
            recent.push_front(Response {
                time: Instant::now(),
                key,
                metadata,
            });
            recent.truncate(MAX_RECENT);
        }
    }

    pub(super) fn take(&self, uri: &str, size: i64) -> Option<Source> {
        let key = fingerprint(uri);
        let mut recent = self.0.borrow_mut();
        let index = recent.iter().position(|item| item.key == key)?;
        let response = recent.remove(index)?;
        if response.time.elapsed() >= MAX_AGE {
            return None;
        }
        Source::new(uri, size, response.metadata)
    }
}

fn candidate(
    request: &ICoreWebView2WebResourceRequest,
    response: &ICoreWebView2WebResourceResponseView,
) -> Result<Option<Metadata>> {
    // SAFETY: The request, response and returned strings belong to this response callback.
    unsafe {
        let mut status = 0;
        response.StatusCode(&mut status)?;
        if status != 200 {
            return Ok(None);
        }
        let mut method = PWSTR::null();
        request.Method(&mut method)?;
        if take_pwstr(method) != "GET" {
            return Ok(None);
        }
        let headers = response.Headers()?;
        let request_headers = request.Headers()?;
        let mut attachment = false.into();
        headers.Contains(w!("Content-Disposition"), &mut attachment)?;
        if !attachment.as_bool() && !navigation(&request_headers)? {
            return Ok(None);
        }
        if !public(&request_headers)? {
            return Ok(None);
        }
        metadata(&headers, &request_headers)
    }
}

fn request_header(headers: &ICoreWebView2HttpRequestHeaders, name: PCWSTR) -> Result<String> {
    let mut value = PWSTR::null();
    // SAFETY: The call returns an owned string consumed before leaving the apartment.
    unsafe {
        let mut present = false.into();
        headers.Contains(name, &mut present)?;
        if !present.as_bool() {
            return Ok(String::new());
        }
        headers.GetHeader(name, &mut value)?;
        Ok(take_pwstr(value))
    }
}

fn navigation(headers: &ICoreWebView2HttpRequestHeaders) -> Result<bool> {
    Ok(matches!(
        request_header(headers, w!("Sec-Fetch-Dest"))?.as_str(),
        "document" | "iframe" | "frame" | "empty"
    ))
}

fn fingerprint(uri: &str) -> [u8; 32] {
    Sha256::digest(uri.split('#').next().unwrap_or_default().as_bytes()).into()
}

fn public(headers: &ICoreWebView2HttpRequestHeaders) -> Result<bool> {
    for name in [
        w!("Cookie"),
        w!("Authorization"),
        w!("Proxy-Authorization"),
        w!("Origin"),
    ] {
        let mut present = false.into();
        // SAFETY: Headers and static names are valid throughout this callback.
        unsafe { headers.Contains(name, &mut present)? };
        if present.as_bool() {
            return Ok(false);
        }
    }
    Ok(true)
}

fn metadata(
    headers: &ICoreWebView2HttpResponseHeaders,
    request: &ICoreWebView2HttpRequestHeaders,
) -> Result<Option<Metadata>> {
    let read = |name: PCWSTR| -> Result<String> {
        let mut value = PWSTR::null();
        // SAFETY: WebView2 allocates the header value on this apartment. Consume it once.
        unsafe {
            let mut present = false.into();
            headers.Contains(name, &mut present)?;
            if !present.as_bool() {
                return Ok(String::new());
            }
            headers.GetHeader(name, &mut value)?;
            Ok(take_pwstr(value))
        }
    };
    if !matches!(read(w!("Content-Encoding"))?.as_str(), "" | "identity") {
        return Ok(None);
    }
    let mut file = Metadata {
        mime: read(w!("Content-Type"))?,
        etag: read(w!("ETag"))?,
        disposition: read(w!("Content-Disposition"))?,
        length: read(w!("Content-Length"))?
            .parse::<i64>()
            .ok()
            .filter(|length| *length >= 0),
        cache_probe: false,
    };
    let range = read(w!("Content-Range"))?;
    if !range.is_empty() {
        let requested = request_header(request, w!("Range"))?;
        let validator = request_header(request, w!("If-Range"))?;
        let Some(total) = cache_probe_total(&file, &range, &requested, &validator) else {
            return Ok(None);
        };
        file.length = Some(total);
        file.cache_probe = true;
    }
    Ok(Some(file))
}

// WebView2 may report 200 for the assembled download but expose the headers of a
// one-byte cache check. Require the operation and Rust's fresh GET to agree on
// the full length and validator. Never copy or append the browser's cached bytes.
fn cache_probe_total(
    file: &Metadata,
    range: &str,
    requested: &str,
    validator: &str,
) -> Option<i64> {
    if file.length != Some(1) || strong_etag(&file.etag).is_none() || validator != file.etag {
        return None;
    }
    let (interval, total) = range.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = interval.split_once('-')?;
    let offset = start.parse::<u64>().ok()?;
    let total = total.parse::<u64>().ok()?;
    if start != end || offset >= total || requested.strip_prefix("bytes=")? != interval {
        return None;
    }
    i64::try_from(total).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate_file() -> Option<Metadata> {
        Some(Metadata {
            mime: "application/octet-stream".to_owned(),
            length: Some(15),
            ..Metadata::default()
        })
    }

    #[test]
    fn only_a_validated_cache_probe_can_describe_a_repeated_full_download() {
        let tag = "\"same-file\"";
        let mut file = Metadata {
            length: Some(1),
            etag: tag.to_string(),
            ..Metadata::default()
        };
        let range = "bytes 32-32/100";
        assert_eq!(
            cache_probe_total(&file, range, "bytes=32-32", tag),
            Some(100)
        );
        for (header, request, validator) in [
            (range, "bytes=32-32", "\"other\""),
            (range, "bytes=31-31", tag),
            ("bytes 32-33/100", "bytes=32-33", tag),
            ("bytes 32-32/32", "bytes=32-32", tag),
            ("bytes 32-32/*", "bytes=32-32", tag),
        ] {
            assert!(cache_probe_total(&file, header, request, validator).is_none());
        }
        file.cache_probe = true;
        file.length = Some(100);
        let url = "https://example.test/file";
        assert!(Source::new(url, -1, file).is_none());
    }

    #[test]
    fn matches_once_in_the_same_view_and_never_relaxes_a_signed_url() {
        let recent = Recent::default();
        let url = "https://example.test/file?a=1%2B2&b=3";
        recent.remember(url, candidate_file());
        assert!(Recent::default().take(url, 15).is_none());
        assert!(recent
            .take("https://example.test/file?a=1+2&b=3", 15)
            .is_none());
        assert_eq!(
            recent.take(&format!("{url}#fragment"), -1).unwrap().size(),
            15
        );
        assert!(recent.take(url, 15).is_none());
    }

    #[test]
    fn rejects_expired_mismatched_or_superseded_responses() {
        let recent = Recent::default();
        let url = "https://example.test/file";
        recent.remember(url, candidate_file());
        recent.remember(url, None);
        assert!(recent.take(url, 15).is_none());
        recent.remember(url, candidate_file());
        assert!(recent.take(url, 17).is_none());
        recent.remember(url, candidate_file());
        recent.0.borrow_mut()[0].time -= MAX_AGE;
        assert!(recent.take(url, 15).is_none());
        for n in 0..=MAX_RECENT {
            recent.remember(&format!("{url}/{n}"), candidate_file());
        }
        assert_eq!(recent.0.borrow().len(), MAX_RECENT);
        assert!(recent.take(&format!("{url}/0"), 15).is_none());
    }
}
