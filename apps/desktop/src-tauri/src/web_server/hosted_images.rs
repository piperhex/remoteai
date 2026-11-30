//! Raster-only image loading for authenticated hosted pages. All target traffic stays on this client.
use std::{
    io::{Cursor, Read},
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{ImageFormat, ImageReader, Limits};
use reqwest::{blocking::Client, redirect::Policy, Url};

const MAX_URL_BYTES: usize = 8_192;
const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const MAX_EDGE: u32 = 8_192;
const MAX_PIXELS: u64 = 16 * 1024 * 1024;
const MAX_ALLOCATION: u64 = 64 * 1024 * 1024;
const MAX_ACTIVE: usize = 4;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REDIRECTS: usize = 5;
const UNAVAILABLE: &str = "client.workspaceActions.thisImageCannotBeDisplayedRightNow";
static ACTIVE: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug, thiserror::Error)]
enum ImageError {
    #[error("Invalid image URL")]
    InvalidUrl,
    #[error("Image loader is busy")]
    Busy,
    #[error("Image request failed")]
    Network(#[from] reqwest::Error),
    #[error("Image could not be read")]
    Read(#[from] std::io::Error),
    #[error("Unsupported image")]
    InvalidImage,
}

struct Permit;
impl Permit {
    fn acquire() -> Result<Self, ImageError> {
        ACTIVE
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |active| {
                (active < MAX_ACTIVE).then_some(active + 1)
            })
            .map_err(|_| ImageError::Busy)?;
        Ok(Self)
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        ACTIVE.fetch_sub(1, Ordering::AcqRel);
    }
}

fn valid_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= MAX_URL_BYTES
}

fn parse_url(value: &str) -> Result<Url, ImageError> {
    if value.len() > MAX_URL_BYTES {
        return Err(ImageError::InvalidUrl);
    }
    let mut url = Url::parse(value).map_err(|_| ImageError::InvalidUrl)?;
    if !valid_url(&url) {
        return Err(ImageError::InvalidUrl);
    }
    url.set_fragment(None);
    Ok(url)
}

fn client() -> Result<Client, ImageError> {
    // This is a fresh unauthenticated client. Never reuse LAN request headers, cloud tokens or cookies.
    Ok(crate::system_proxy::apply(Client::builder())
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(Duration::from_secs(5))
        .referer(false)
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() >= MAX_REDIRECTS || !valid_url(attempt.url()) {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build()?)
}

fn read_image(response: reqwest::blocking::Response) -> Result<Vec<u8>, ImageError> {
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|size| size > MAX_IMAGE_BYTES as u64)
    {
        return Err(ImageError::InvalidImage);
    }
    if let Some(mime) = response.headers().get(reqwest::header::CONTENT_TYPE) {
        let mime = mime
            .to_str()
            .unwrap_or_default()
            .split(';')
            .next()
            .unwrap_or_default()
            .trim();
        if !matches!(
            mime,
            "image/png"
                | "image/jpeg"
                | "image/webp"
                | "image/gif"
                | "image/x-icon"
                | "image/vnd.microsoft.icon"
                | "application/octet-stream"
        ) {
            return Err(ImageError::InvalidImage);
        }
    }
    let mut bytes = Vec::new();
    response
        .take((MAX_IMAGE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err(ImageError::InvalidImage);
    }
    Ok(bytes)
}

fn rasterize(bytes: &[u8]) -> Result<String, ImageError> {
    let format = image::guess_format(bytes).map_err(|_| ImageError::InvalidImage)?;
    if !matches!(
        format,
        ImageFormat::Png
            | ImageFormat::Jpeg
            | ImageFormat::WebP
            | ImageFormat::Gif
            | ImageFormat::Ico
    ) {
        return Err(ImageError::InvalidImage);
    }
    let (width, height) = ImageReader::with_format(Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| ImageError::InvalidImage)?;
    if width == 0
        || height == 0
        || width > MAX_EDGE
        || height > MAX_EDGE
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err(ImageError::InvalidImage);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_EDGE);
    limits.max_image_height = Some(MAX_EDGE);
    limits.max_alloc = Some(MAX_ALLOCATION);
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| ImageError::InvalidImage)?;
    let mut output = Cursor::new(Vec::new());
    // Re-encoding removes metadata/trailing active content; SVG and HTML are never returned to a browser.
    image
        .write_to(&mut output, ImageFormat::Png)
        .map_err(|_| ImageError::InvalidImage)?;
    let bytes = output.into_inner();
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(ImageError::InvalidImage);
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

fn load_image(url: &str) -> Result<String, ImageError> {
    let url = parse_url(url)?;
    let _permit = Permit::acquire()?;
    let response = client()?
        .get(url)
        .header(
            reqwest::header::ACCEPT,
            "image/png,image/jpeg,image/webp,image/gif,image/x-icon",
        )
        .send()?;
    rasterize(&read_image(response)?)
}

/// Called only from the authenticated hosted invoke request worker, never the native UI thread.
pub(super) fn load(url: String) -> Result<String, String> {
    load_image(&url).map_err(|_| UNAVAILABLE.to_owned())
}

#[cfg(test)]
#[path = "hosted_images_tests.rs"]
mod tests;
